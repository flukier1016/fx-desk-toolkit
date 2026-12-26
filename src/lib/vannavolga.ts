/** L2 · vanna-volga:给障碍、触碰、双边不触碰加上微笑修正。
 *
 *  敲出类合约 = 到期支付(只算障碍安全一侧) − 途中碰过障碍又回来的部分。
 *  到期支付是欧式的,直接按微笑定价;后一部分用 vanna-volga 估:拿 25Δ 看跌、ATM、25Δ 看涨三只香草,在 ATM 波动率上配平它的
 *  vega、vanna、volga,这三只香草按市场波动率比按 ATM 波动率贵多少,它就跟着贵多少。碰到障碍对冲就拆掉,所以修正再乘全程没碰到的概率。
 *  普通敲出(障碍在虚值一侧)的拼法与 QuantLib 的 VannaVolgaBarrierEngine 相同,只是它在两翼用 vanna-volga 插值、这里用 SABR,
 *  结果差几个基点以内;教科书写法是整张合约都用 vanna-volga 估,反向敲出的误差更大。远期背着障碍走时另打折扣,见 keep。与两个完整模型的对比见 vannavolga.test.ts。
 *
 *  这是交易台常用的近似,不是模型价:各家的权重取法不同,微笑越陡、障碍越近、利差比波动率大得越多,越不准。
 *  不变量:微笑全平 → 修正为零;敲入 + 敲出 = 微笑上的香草;触碰 + 不触碰 = 贴现因子;障碍远去 → 微笑上的欧式价;贴近障碍 → 敲出归零;
 *  障碍越远触碰越便宜;双边不触碰 ≥ 两个单边之和 − 贴现因子。
 */
import { d12, gk, gkPrice, type CP } from "./gk";
import { barrierPrice, bgkAdjustedBarrier, discretePrice, payoffAtExpiry, watched, type BarrierCtx, type Book, type InOut, type UpDown } from "./barrier";
import { assetDigital, cashDigital, doubleNoTouch, noTouch, oneTouch, smileDigital, type PayCcy, type PayTiming } from "./digital";
import type { SmileStrikeRow } from "./smile";

/** sigma 是 ATM 波动率;smile 要有 25ΔP、ATM、25ΔC 三行,vol 对行权价连续可导(surface.ts 的 SmileModel 就是) */
export interface VvMkt {
  S: number; rd: number; rf: number; sigma: number; T: number;
  smile: { rows: Pick<SmileStrikeRow, "label" | "strike" | "sigma">[]; vol: (K: number) => number };
}
export interface VvPrice {
  flat: number;    // 理论价:只用 ATM 波动率
  price: number;   // 计入微笑的价格
  weight: number;  // 全程没碰到障碍的概率,修正按它打折;离散监控时不算到期那一眼,所以只看一次就是微笑上的欧式价
  capped: boolean; // 修正越过无套利边界太多(期权超过名义的万分之一,触碰超过赔付的 1%),只能停在边界上
}
export interface VvHedge { label: string; cp: CP; K: number; sigma: number; qty: number }
type Terms = Pick<BarrierCtx, "K" | "B" | "rebate">;

/** 以即期和波动率为自变量的单一波动率价格 */
type Flat = (S: number, sigma: number) => number;
export function vannaVolga({ S, rd, rf, sigma, T, smile }: VvMkt) {
  const v = sigma * Math.sqrt(T), df = Math.exp(-rd * T), full = (ccy: PayCcy) => (ccy === "dom" ? df : S * Math.exp(-rf * T));
  const carry = ((rd - rf) * T) / v; // 远期离现价几个标准差,正数是在上方
  // 欧式零件在 ATM 波动率上和在微笑上各有一套
  const flatBook = (s: number, sig: number): Book => ({
    van: (cp, K) => gkPrice(cp, { S: s, K, rd, rf, sigma: sig, T }),
    dig: (cp, K, ccy) => (ccy === "dom" ? cashDigital : assetDigital)(cp, { S: s, K, rd, rf, sigma: sig, T }),
  });
  const smileBook: Book = {
    van: (cp, K) => gkPrice(cp, { S, K, rd, rf, sigma: smile.vol(K), T }),
    dig: (cp, K, ccy) => smileDigital(cp, { S, K, rd, rf, T }, smile.vol, ccy),
  };
  /** 三只对冲香草:d1 和 vega 按 ATM 波动率算;rich 是市场价比 ATM 波动率价贵多少 */
  const legs = (["25ΔP", "ATM", "25ΔC"] as const).map((label) => {
    const r = smile.rows.find((x) => x.label === label)!, cp: CP = label === "25ΔP" ? "put" : "call", q = { S, K: r.strike, rd, rf, sigma, T };
    return { label, cp, K: r.strike, sigma: r.sigma, d: d12(S, r.strike, rd, rf, sigma, T)[0], vega: gk(cp, q).vega, rich: gkPrice(cp, { ...q, sigma: r.sigma }) - gkPrice(cp, q) };
  });

  /** 配平 f 的 vega、vanna、volga 要各买多少。香草的 vanna/vega 是 d1 的一次式、volga/vega 是二次式,
   *  所以三元方程组就是以 d1 为节点的拉格朗日插值,不用解矩阵。near:即期离最近障碍的距离,差分不能跨过去 */
  const match = (f: Flat, near: number): number[] => {
    const ds = Math.min(S * 1e-3, 0.02 * v * S, near / 3), dv = 0.01 * sigma;
    const d1 = (g: (e: number) => number, e: number) => (8 * (g(e) - g(-e)) - (g(2 * e) - g(-2 * e))) / (12 * e); // 五点差分
    const vegaAt = (s: number) => d1((e) => f(s, sigma + e), dv);
    const vega = vegaAt(S), vanna = d1((e) => vegaAt(S + e), ds);
    const volga = (16 * (f(S, sigma + dv) + f(S, sigma - dv)) - f(S, sigma + 2 * dv) - f(S, sigma - 2 * dv) - 30 * f(S, sigma)) / (12 * dv * dv);
    const m1 = (vega - S * vanna) * v, m2 = sigma * volga + v * m1; // Σ qᵢ·vegaᵢ·d1ᵢ 与 Σ qᵢ·vegaᵢ·d1ᵢ²
    return legs.map((l, i) => {
      const p = legs[(i + 1) % 3].d, q = legs[(i + 2) % 3].d;
      return (m2 - (p + q) * m1 + p * q * vega) / ((l.d - p) * (l.d - q) * l.vega);
    });
  };

  /** vanna-volga 那一部分留几成。远期背着障碍走时,碰不碰主要在开头 T/carry² 这段时间里决定,之后就没有敞口了;
   *  三只香草的敞口却一直留到到期,全额照搬会修过头:利差大时连方向都会反,障碍更远的触碰反而更贵 */
  const keep = (up: boolean) => (up === carry < 0 ? 1 / (1 + carry * carry) : 1);
  /** ko:单一波动率的敲出价;end:它的到期支付;near:即期离障碍的距离 */
  const correct = (ko: Flat, end: (b: Book) => number, weight: number, near: number, part: number) => {
    const flat = ko(S, sigma), european = end(smileBook);
    const cost = match((s, sig) => end(flatBook(s, sig)) - ko(s, sig), near).reduce((a, q, i) => a + q * legs[i].rich, 0);
    return { flat, weight, european, raw: flat + weight * (european - end(flatBook(S, sigma)) - part * cost) };
  };
  /** 敲出类合约不会是负数,也不会比它的到期支付更贵;slack:越过多少算不可靠 */
  const settle = ({ flat, weight, european, raw }: ReturnType<typeof correct>, slack: number, shift = 0): VvPrice => {
    const price = Math.max(Math.min(raw + shift, european), 0);
    return { flat, price, weight, capped: Math.abs(raw - price) > slack };
  };
  const dead: VvPrice = { flat: 0, price: 0, weight: 0, capped: false }, unit = (ccy: PayCcy) => (ccy === "dom" ? 1 : S);

  /** 离散监控(看 obs 次)的零件,和连续监控的一样都是即期、波动率的函数 */
  const seen = (cp: CP, ud: UpDown, K: number, B: number, obs: number) => (s: number, sig: number) => watched(cp, ud, { S: s, K, B, rd, rf, sigma: sig, T }, obs);
  /** 即期离障碍的距离;离散监控时按外移后的障碍算 */
  const away = (B: number, obs?: number, ud?: UpDown) => Math.abs((obs ? bgkAdjustedBarrier(B, S, sigma, T, obs, ud) : B) - S);

  /** 单边不触碰,到期付 1 单位。给 obs 就是离散监控,付本币 */
  const noTouchVv = (H: number, ccy: PayCcy = "dom", obs?: number): VvPrice => {
    const [cp, ud]: [CP, UpDown] = H < S ? ["call", "down"] : ["put", "up"]; // 到期落在触碰价的安全一侧
    if (H === S && !obs) return dead;
    const w = obs && seen(cp, ud, H, H, obs), stay: Flat = w ? (s, sig) => w(s, sig).stay : (s, sig) => noTouch(s, H, rd, rf, sig, T, ccy);
    return settle(correct(stay, (b) => b.dig(cp, H, ccy), w ? w(S, sigma).before : noTouch(S, H, rd, rf, sigma, T) / df, away(H, obs, ud), keep(H > S)), 0.01 * unit(ccy));
  };
  /** 单边触碰。触碰即付的按理论价的比例放大:两种付法只差一段利息 */
  const oneTouchVv = (H: number, timing: PayTiming = "expiry", ccy: PayCcy = "dom", obs?: number): VvPrice => {
    const n = noTouchVv(H, ccy, obs), w = obs && seen("call", H < S ? "down" : "up", H, H, obs)(S, sigma);
    const [flat, late] = [timing, "expiry" as const].map((t) => (w ? (t === "hit" ? w.hit : df - w.stay) : oneTouch(S, H, rd, rf, sigma, T, t, ccy)));
    return { ...n, flat, price: (full(ccy) - n.price) * (late > 0 ? flat / late : 1) };
  };
  /** 双边不触碰,到期付 1 单位。再夹在两个单边不触碰给出的上下限之间:不比任何一个贵,也不低于两个之和减去贴现因子 */
  const doubleNoTouchVv = (L: number, U: number, ccy: PayCcy = "dom"): VvPrice => {
    if (S <= L || S >= U) return dead;
    const x = settle(correct(
      (s, sig) => doubleNoTouch(s, L, U, rd, rf, sig, T, ccy), (b) => b.dig("call", L, ccy) - b.dig("call", U, ccy),
      doubleNoTouch(S, L, U, rd, rf, sigma, T) / df, Math.min(S - L, U - S), 1,
    ), 0.01 * unit(ccy));
    const [a, b] = [L, U].map((H) => noTouchVv(H, ccy)), price = Math.min(Math.max(x.price, a.price + b.price - full(ccy)), a.price, b.price);
    return { ...x, price, capped: x.capped || Math.abs(price - x.price) > 0.01 * unit(ccy) || (price !== x.price && (a.capped || b.capped)) };
  };

  /** 障碍期权。敲入 = 微笑上的香草 − 敲出;返还金就是一张触碰或不触碰,单独修正 */
  const barrierVv = (cp: CP, ud: UpDown, io: InOut, { K, B, rebate = 0 }: Terms, obs?: number): VvPrice => {
    const flat = barrierPrice(cp, ud, io, { S, K, B, rd, rf, sigma, T, rebate }, obs);
    if (!obs && (ud === "down" ? S <= B : S >= B)) return { flat, price: io === "in" ? smileBook.van(cp, K) : rebate, weight: 0, capped: false }; // 连续监控已经触碰;离散监控还没到观察日,照常算
    const weight = obs ? seen(cp, ud, K, B, obs)(S, sigma).before : noTouch(S, B, rd, rf, sigma, T) / df;
    const bare = (x: CP) => {
      const w = obs && seen(x, ud, K, B, obs), out: Flat = w ? (s, sig) => w(s, sig).out : (s, sig) => barrierPrice(x, ud, "out", { S: s, K, B, rd, rf, sigma: sig, T });
      return correct(out, (b) => payoffAtExpiry(b, x, ud, K, B), weight, away(B, obs, ud), keep(ud === "up"));
    };
    // 敲出看涨 − 敲出看跌 = 不触碰(付外币) − K·不触碰(付本币)。有一边越过边界时,两边挪同样多,这个关系才不会断
    const x = bare(cp), y = bare(cp === "call" ? "put" : "call");
    const shift = Math.min(Math.max(0, -x.raw, -y.raw), x.european - x.raw, y.european - y.raw);
    const ko = settle(x, 1e-4 * S, shift);
    const back = rebate ? (io === "out" ? oneTouchVv(B, "hit", "dom", obs) : noTouchVv(B, "dom", obs)) : dead;
    return { ...ko, flat, price: (io === "out" ? ko.price : Math.max(smileBook.van(cp, K) - ko.price, 0)) + rebate * back.price, capped: ko.capped || back.capped };
  };
  /** 配平障碍期权 vega、vanna、volga 的三只香草,数量以合约的 1 单位名义计 */
  const barrierHedge = (cp: CP, ud: UpDown, io: InOut, { K, B, rebate }: Terms, obs?: number): VvHedge[] => {
    const q = match((s, sig) => (obs ? discretePrice : barrierPrice)(cp, ud, io, { S: s, K, B, rd, rf, sigma: sig, T, rebate }, obs!), away(B, obs, ud));
    return legs.map((l, i) => ({ label: l.label, cp: l.cp, K: l.K, sigma: l.sigma, qty: q[i] }));
  };

  /** 误差明显变大、页面要提示只作参考的两种行情。wide:利差比波动率大得多;
   *  steep:微笑相对 ATM 太陡。两条线都没过时,区间放宽、双边不触碰反而变便宜的幅度不超过赔付的 3.5%,过了线很快变大 */
  const [put, , call] = legs, steep = Math.abs(call.sigma - put.sigma) > 0.5 * sigma || (call.sigma + put.sigma) / 2 - sigma > 0.15 * sigma;
  return { carry, wide: Math.abs(carry) > 1, steep, noTouch: noTouchVv, oneTouch: oneTouchVv, doubleNoTouch: doubleNoTouchVv, barrier: barrierVv, barrierHedge };
}
export type VannaVolga = ReturnType<typeof vannaVolga>;
