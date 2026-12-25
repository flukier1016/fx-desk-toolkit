/** 障碍期权(连续监控闭式解, 反射/镜像法)+ 离散监控(BGK 平移,再补一阶)
 *  与《完整版》§14 一致:敲出 = 香草 − (B/S)^{2λ−2}·镜像香草 ; in–out 平价 ; BGK 平移。
 *  实现采用 Reiner–Rubinstein 标准分解(A/B/C/D 块 + rebate 的 E/F 块),支持 8 种(上下 × 敲入/敲出 × call/put)。
 *  敲入和敲出各走各的分解,不互相用平价倒推;否则“KI+KO=香草”只是恒真式,查不出错。
 */
import { expPhi } from "./norm";
import { gk, gkPrice, fwd, type CP } from "./gk";
import { cashDigital, oneTouch, noTouch, type PayCcy } from "./digital";

export type InOut = "out" | "in";
export type UpDown = "down" | "up";

export interface BarrierCtx {
  S: number; K: number; B: number; rd: number; rf: number; sigma: number; T: number;
  /** 返还金(本币,每 1 外币名义):敲出时触碰即付;敲入时到期仍未敲入才付 */
  rebate?: number;
}

function blocks({ S, K, B, rd, rf, sigma, T }: BarrierCtx, cp: CP, eta: 1 | -1) {
  // eta: down=+1, up=−1 ; w: call=+1, put=−1
  const w = cp === "call" ? 1 : -1;
  const v = sigma * Math.sqrt(T);
  const lam = (rd - rf) / (sigma * sigma) + 0.5; // = (rd−rf+σ²/2)/σ² ,即手册的 λ
  const pvS = S * Math.exp(-rf * T), pvK = K * Math.exp(-rd * T);
  const h = Math.log(B / S), k = Math.log(S / K);
  // 镜像块带 (B/S)^{2λ} 与 (B/S)^{2λ−2} 两个幂;和尾部概率合并取指数,低波动时才不会 Infinity·0
  const block = (s: 1 | -1, d: number, g: number) =>
    w * (pvS * expPhi(2 * lam * h * g, s * d) - pvK * expPhi((2 * lam - 2) * h * g, s * (d - v)));
  const W = w as 1 | -1;
  return {
    A: block(W, k / v + lam * v, 0),
    B: block(W, -h / v + lam * v, 0),
    C: block(eta, (2 * h + k) / v + lam * v, 1),
    D: block(eta, h / v + lam * v, 1),
  };
}

const touched = (ud: UpDown, S: number, B: number) => (ud === "down" ? S <= B : S >= B);
/** 有输入缺失就整体返回 NaN。不能指望它自己传播:反向敲出的“恒为 0”分支、K 与 B 的比较都会把 NaN 吞掉 */
const missing = (c: BarrierCtx) => Number.isNaN(c.S + c.K + c.B + c.rd + c.rf + c.sigma + c.T + (c.rebate ?? 0));

/** σ√T = 0:路径确定(S 单调走到 F),只需看途中是否越过 B */
function degenerate(cp: CP, ud: UpDown, io: InOut, c: BarrierCtx): number {
  const hit = touched(ud, fwd(c.S, c.rd, c.rf, Math.max(c.T, 0)), c.B);
  if (io === "in") return hit ? gkPrice(cp, c) : (c.rebate ?? 0) * Math.exp(-c.rd * Math.max(c.T, 0));
  return hit ? (c.rebate ?? 0) * oneTouch(c.S, c.B, c.rd, c.rf, 0, c.T, "hit") : gkPrice(cp, c);
}

/** 敲入期权:Reiner–Rubinstein 分解 */
export function knockIn(cp: CP, ud: UpDown, c: BarrierCtx): number {
  if (missing(c)) return NaN;
  if (touched(ud, c.S, c.B)) return gkPrice(cp, c); // 已触碰=香草
  if (c.sigma * Math.sqrt(c.T) === 0) return degenerate(cp, ud, "in", c);
  const x = blocks(c, cp, ud === "down" ? 1 : -1);
  const hiK = c.K > c.B;
  const px = cp === "call"
    ? (ud === "down" ? (hiK ? x.C : x.A - x.B + x.D) : (hiK ? x.A : x.B - x.C + x.D))
    : (ud === "up" ? (hiK ? x.A - x.B + x.D : x.C) : (hiK ? x.B - x.C + x.D : x.A));
  const reb = c.rebate ? c.rebate * noTouch(c.S, c.B, c.rd, c.rf, c.sigma, c.T) : 0;
  return Math.max(px, 0) + reb;
}

/** 敲出期权:Reiner–Rubinstein 分解 */
export function knockOut(cp: CP, ud: UpDown, c: BarrierCtx): number {
  if (missing(c)) return NaN;
  if (touched(ud, c.S, c.B)) return c.rebate ?? 0; // 已敲出:只剩返还金
  if (c.sigma * Math.sqrt(c.T) === 0) return degenerate(cp, ud, "out", c);
  const x = blocks(c, cp, ud === "down" ? 1 : -1);
  const hiK = c.K > c.B;
  const px = cp === "call"
    ? (ud === "down" ? (hiK ? x.A - x.C : x.B - x.D) : (hiK ? 0 : x.A - x.B + x.C - x.D))
    : (ud === "up" ? (hiK ? x.B - x.D : x.A - x.C) : (hiK ? x.A - x.B + x.C - x.D : 0));
  const reb = c.rebate ? c.rebate * oneTouch(c.S, c.B, c.rd, c.rf, c.sigma, c.T, "hit") : 0;
  return Math.max(px, 0) + reb; // 只抹掉 1e-17 量级的舍入负数
}

/** −ζ(1/2)/√(2π):BGK 修正常数 */
export const BGK_BETA = 0.5825971579390106;

const bgkFactor = (sigma: number, T: number, m: number) => Math.exp(BGK_BETA * sigma * Math.sqrt(T / Math.max(m, 1)));
/** BGK 离散监控修正:把 B 沿“远离现价”方向平移 exp(±0.5826·σ√Δt) */
export const bgkAdjustedBarrier = (B: number, S: number, sigma: number, T: number, mObs: number): number =>
  B < S ? B / bgkFactor(sigma, T, mObs) : B * bgkFactor(sigma, T, mObs);

/** 欧式价格的两个零件:香草和到期数字 */
export interface Book { van: (cp: CP, K: number) => number; dig: (cp: CP, K: number, ccy: PayCcy) => number }
/** 向下障碍的看涨、向上障碍的看跌是普通敲出(障碍在虚值一侧),另外两种是反向敲出 */
const regular = (cp: CP, ud: UpDown) => (cp === "call") === (ud === "down");
/** 敲出期权的到期支付,只算障碍安全一侧,拆成香草和到期数字 */
export function payoffAtExpiry(b: Book, cp: CP, ud: UpDown, K: number, B: number): number {
  const beyond = cp === "call" ? K >= B : K <= B, gap = Math.abs(B - K); // 行权价在障碍的实值一侧
  if (regular(cp, ud)) return beyond ? b.van(cp, K) : b.van(cp, B) + gap * b.dig(cp, B, "dom");
  return beyond ? 0 : b.van(cp, K) - b.van(cp, B) - gap * b.dig(cp, B, "dom");
}

/** 离散监控的零件:stay 每次观察都没越界、到期付 1;hit 第一次观察到越界当时付 1;out 敲出价,不含返还金;before 到期那一眼之前都没越界的概率 */
export interface Watched { stay: number; hit: number; out: number; before: number }
/** 每隔 Δt = T/m 看一次,最后一次在到期日。BGK:障碍外移到 H,再按连续监控算。这样还差一阶,差在时间上:
 *  第一次观察到越界,平均比连续路径碰到 H 晚 Δt/4(Howison–Steinberg 2007,4.2 节给返还金推出的是同一个 1/4),
 *  所以“每次都没越界”相当于到 T + Δt/4 没碰过 H。反向敲出在障碍处还有赔付,只移障碍会多算不少:看 3 次、障碍在一个 σ√T 处的看涨贵 18%,
 *  补上这一阶差 1%。只看一次就是到期看一眼,有闭式解。障碍的方向由 ud 定,S 可以落在 B 与 H 之间(差分要用) */
export function watched(cp: CP, ud: UpDown, { S, K, B, rd, rf, sigma, T }: BarrierCtx, m: number): Watched {
  const once = m <= 1, dt = T / Math.max(m, 1), g = bgkFactor(sigma, T, m), H = ud === "down" ? B / g : B * g;
  if (!once && touched(ud, S, H)) return { stay: 0, hit: 1, out: 0, before: 0 };
  const at = { S, K: B, rd, rf, sigma, T }, clear = (t: number) => noTouch(S, H, rd, rf, sigma, t) * Math.exp(rd * t), df = Math.exp(-rd * T);
  const stay = once ? cashDigital(ud === "down" ? "call" : "put", at) : df * clear(T + dt / 4), whole = once ? df : df * clear(T);
  const parts: Book = {
    van: (x, k) => (once ? gkPrice(x, { ...at, K: k }) : knockOut(x, ud, { ...at, K: k, B: H })),
    dig: () => (regular(cp, ud) ? stay : whole - stay),
  };
  return {
    stay, out: Math.max(payoffAtExpiry(parts, cp, ud, K, B), 0), before: once ? 1 : clear(T - 0.75 * dt),
    hit: once ? df - stay : oneTouch(S, H, rd, rf, sigma, T + dt / 4, "hit") * Math.exp((-rd * dt) / 4),
  };
}
/** 离散监控的价格。敲入 = 香草 − 敲出 */
export function discretePrice(cp: CP, ud: UpDown, io: InOut, c: BarrierCtx, m: number): number {
  const w = watched(cp, ud, c, m), rebate = c.rebate ?? 0;
  return io === "out" ? w.out + rebate * w.hit : Math.max(gkPrice(cp, c) - w.out, 0) + rebate * w.stay;
}

export function barrierPrice(
  cp: CP, ud: UpDown, io: InOut, c: BarrierCtx,
  discreteObs?: number, // 传入观察次数则按离散监控算
): number {
  if (discreteObs && discreteObs > 0 && !missing(c) && !touched(ud, c.S, c.B) && c.sigma * Math.sqrt(c.T) > 0) return discretePrice(cp, ud, io, c, discreteObs);
  return io === "in" ? knockIn(cp, ud, c) : knockOut(cp, ud, c);
}

export interface BarrierGreeks { price: number; delta: number; gamma: number; vegaPct: number; }

/** 差分希腊字母。即期步长取 S 的万分之一,不超过一个标准差的 2%,也不超过漂移与波动相当的那段距离 σ²/|rd−rf| 的 0.5%(利差比波动率大得多时,
 *  障碍附近的价格就在这么窄的一段里变完);差分点越过障碍会把“已敲出”的价格混进来,离障碍太近时步长缩到距离的一半 */
export function barrierGreeks(cp: CP, ud: UpDown, io: InOut, c: BarrierCtx, discreteObs?: number): BarrierGreeks {
  if (touched(ud, c.S, c.B)) { // 已经触碰:敲出不再有风险,敲入就是香草
    const g = gk(cp, c), live = io === "in" ? 1 : 0;
    return { price: barrierPrice(cp, ud, io, c), delta: live * g.deltaSpot, gamma: live && g.gamma, vegaPct: live * g.vegaPct };
  }
  const f = (S: number, sigma = c.sigma) => (discreteObs && c.sigma * Math.sqrt(c.T) > 0 ? discretePrice : barrierPrice)(cp, ud, io, { ...c, S, sigma }, discreteObs!);
  const eff = discreteObs ? bgkAdjustedBarrier(c.B, c.S, c.sigma, c.T, discreteObs) : c.B;
  const gap = Math.abs(eff - c.S);
  const sd = c.S * c.sigma * Math.sqrt(c.T);
  const drift = (0.005 * c.S * c.sigma * c.sigma) / Math.abs(c.rd - c.rf); // 利差为零时是无穷大,不起作用
  const h = Math.min(c.S * 1e-4, sd > 0 ? 0.02 * sd : Infinity, sd > 0 ? drift : Infinity, gap > 0 ? gap / 2 : Infinity), dv = Math.min(1e-4, c.sigma / 2);
  const p0 = f(c.S), up = f(c.S + h), dn = f(c.S - h);
  return {
    price: p0, delta: (up - dn) / (2 * h), gamma: h < 2e-7 * c.S ? NaN : (up - 2 * p0 + dn) / (h * h), // 几乎贴在障碍上:二阶差分只剩舍入噪声,不给数
    vegaPct: ((f(c.S, c.sigma + dv) - f(c.S, c.sigma - dv)) / (2 * dv)) * 0.01,
  };
}
