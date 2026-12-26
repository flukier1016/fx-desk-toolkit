/** L2 · 把 ATM/RR/BF 报价变成一条可按行权价取值的微笑:锚点行权价 + SABR 参数。
 *  微笑页、组合策略、客户结构都从这里取,同一组报价只对应一条微笑。 */
import { fwd, gk, gkPrice, strikeFromDelta, type CP, type DeltaConv, type GKInputs } from "./gk";
import { calibrateSabr, sabrVol, type SabrParams } from "./sabr";
import { smileStrikes, type SmileStrikeRow } from "./smile";
import { defaultDelta, pairConv, type AtmConv, type BfConv } from "./conventions";

export interface SmileInputs {
  S: number; rd: number; rf: number; T: number; sigma: number;
  rr25: number; bf25: number; rr10?: number; bf10?: number;
}
export interface SmileModel {
  F: number; rows: SmileStrikeRow[]; sabr: SabrParams; rmse: number;
  exact: boolean; // false:报价超出 SABR 能表达的形状,曲线只是最小二乘近似
  bf25: number;   // 微笑口径的 BF:两翼 σ 的均值减 ATM
  bf10?: number;  // 10Δ 的同一个数;报价推不出来时是 NaN,没给 10Δ 时没有
  vol: (K: number) => number;
}

type Marks = { m: SmileInputs; conv: DeltaConv; atm: AtmConv; wings: boolean };
/** 三个锚点(25Δ 看跌、ATM、25Δ 看涨);行权价解不出来或顺序不对时为 null */
function anchors({ m, conv, atm, wings }: Marks, bf25: number) {
  const rows = smileStrikes(
    { atm: m.sigma, rr25: m.rr25, bf25, ...(wings ? { rr10: m.rr10, bf10: m.bf10 } : {}) }, m.S, m.rd, m.rf, m.T, conv, atm,
  );
  const at = (label: string) => rows.find((r) => r.label === label)!;
  const p = at("25ΔP"), a = at("ATM"), c = at("25ΔC");
  return [p, a, c].every((r) => r.sigma > 0 && Number.isFinite(r.strike)) && p.strike < a.strike && a.strike < c.strike ? { rows, p, a, c } : null;
}

/** bf25 已是微笑口径(两翼均值减 ATM)时,直接按三个锚点校准 */
function calibrate(k: Marks, bf25: number): SmileModel | null {
  const r = anchors(k, bf25), F = fwd(k.m.S, k.m.rd, k.m.rf, k.m.T);
  if (!r) return null;
  const { params, rmse, exact } = calibrateSabr({
    F, T: k.m.T, Katm: r.a.strike, sigAtm: r.a.sigma, Kp: r.p.strike, sigP: r.p.sigma, Kc: r.c.strike, sigC: r.c.sigma,
  });
  return { F, rows: r.rows, sabr: params, rmse, exact, bf25, ...(k.wings ? { bf10: k.m.bf10 } : {}), vol: (K) => sabrVol(F, K, k.m.T, params) };
}

/** 过三个锚点、以 ln K 为自变量的抛物线 */
function parabola({ p, a, c }: { p: SmileStrikeRow; a: SmileStrikeRow; c: SmileStrikeRow }) {
  const [xp, xa, xc] = [p, a, c].map((r) => Math.log(r.strike));
  const l = (p.sigma - a.sigma) / (xp - xa), r = (c.sigma - a.sigma) / (xc - xa), q = (r - l) / (xc - xp);
  return (K: number) => { const x = Math.log(K); return a.sigma + (x - xa) * (l + q * (x - xp)); };
}

/** 一笔市场宽跨:两条腿同用 σ = ATM + BF 定价,行权价也按这个 σ 反解。返回某条微笑给这两个行权价定的价与它差多少,折成波动率 */
function strangleGap({ m: { S, rd, rf, T, sigma }, conv }: Marks, delta: number, bf: number): ((vol: (K: number) => number) => number) | null {
  const ms = sigma + bf;
  if (!(ms > 0)) return null;
  const at = (cp: CP): GKInputs => ({ S, rd, rf, T, sigma: ms, K: strikeFromDelta(cp, delta, S, rd, rf, ms, T, conv) });
  const c = at("call"), p = at("put"), target = gkPrice("call", c) + gkPrice("put", p), slope = gk("call", c).vega + gk("put", p).vega;
  return (vol) => (gkPrice("call", { ...c, sigma: vol(c.K) }) + gkPrice("put", { ...p, sigma: vol(p.K) }) - target) / slope;
}

/** 市场宽跨 → 微笑口径的 BF。离岸报的 BF 对应一笔宽跨:两条腿同用 σ = ATM + BF 定价,25Δ 行权价也按这个 σ 反解。
 *  微笑给这同样两个行权价定价,总价要与它相等;满足这一点的“两翼均值减 ATM”才能拿去算两翼的 σ。
 *  RR 接近零时两者几乎相同,RR 大时差得多(Reiswich–Wystup 2010 的 USDJPY:报价 0.184%,微笑上是 0.419%;那是抛物线的结果,这里用 SABR 得 0.468%) */
function fromMarketStrangle(k: Marks): SmileModel | null {
  const { bf25 } = k.m, gap = strangleGap(k, 0.25, bf25);
  if (!gap) return null;
  // 先用过三个锚点的抛物线求 BF:它总能精确穿过报价,报价接近全平或 SABR 拟合不了时也不会跑偏
  let x = bf25;
  for (let i = 0; i < 40; i++) {
    const r = anchors(k, x);
    if (!r) return null;
    const g = gap(parabola(r));
    if (!Number.isFinite(g)) return null;
    x -= g;
    if (Math.abs(g) < 1e-12) break;
  }
  // 再换成 SABR 收尾。抛物线停的地方 SABR 可能刚好拟合不了,再走几步常常就有精确解;走了几步还不行,才停在第一次校准上,由 exact = false 告诉使用者
  let x0 = NaN, g0 = NaN, first: SmileModel | null = null, rough = 0;
  for (let i = 0; i < 16; i++) {
    const model = calibrate(k, x);
    if (!model) return first && { ...first, exact: false };
    first ??= model;
    if (!model.exact && ++rough > 4) break;
    const g = gap(model.vol);
    if (model.exact && Math.abs(g) < (i < 12 ? 5e-10 : 2e-9)) return model; // SABR 拟合自己的残差可能就有 1e-9
    const secant = (g - g0) / (x - x0);
    [x0, g0, x] = [x, g, x - g / (Math.abs(x - x0) > 1e-6 && secant > 0.25 ? secant : 1)];
  }
  return first && { ...first, exact: false };
}

/** 10Δ 的市场宽跨 → 微笑口径,锚点行跟着换。10Δ 不参与校准,所以 25Δ 以内仍是 SABR;往外按 ln K 线性加一段,到 10Δ 锚点正好补齐
 *  报价与 SABR 外推之差。差为零时(10Δ 报价就在 SABR 上)结果与怎么补无关 */
function convertWings(k: Marks, base: SmileModel): SmileModel {
  const bf10 = k.m.bf10!, gap = strangleGap(k, 0.1, bf10), at = (rows: SmileStrikeRow[], label: string) => rows.find((r) => r.label === label)!;
  const rowsAt = (x: number) => smileStrikes({ atm: k.m.sigma, rr25: k.m.rr25, bf25: base.bf25, rr10: k.m.rr10, bf10: x }, k.m.S, k.m.rd, k.m.rf, k.m.T, k.conv, k.atm);
  const extended = (rows: SmileStrikeRow[]) => {
    const [p, c] = (["P", "C"] as const).map((w) => {
      const near = Math.log(at(rows, `25Δ${w}`).strike), r = at(rows, `10Δ${w}`), far = Math.log(r.strike);
      return { near, far, slope: (w === "C" ? far > near : far < near) ? (r.sigma - base.vol(r.strike)) / (far - near) : NaN };
    });
    return (K: number) => { const x = Math.log(K); return base.vol(K) + (x > c.near ? c.slope * (x - c.near) : x < p.near ? p.slope * (x - p.near) : 0); };
  };
  let x = bf10, x0 = NaN, g0 = NaN;
  for (let i = 0; gap && i < 40; i++) {
    const rows = rowsAt(x), g = gap(extended(rows));
    if (!Number.isFinite(g)) break;
    if (Math.abs(g) < 1e-12) return { ...base, rows, bf10: x };
    const secant = (g - g0) / (x - x0);
    [x0, g0, x] = [x, g, x - g / (secant > 0.25 ? secant : 1)];
  }
  return { ...base, rows: base.rows.map((r) => (r.label.startsWith("10") ? { ...r, sigma: NaN, strike: NaN } : r)), bf10: NaN };
}

/** 输入不全或某个锚点行权价不存在时返回 null。10Δ 只用来对照外推,推不出来时那两行是 NaN,不影响曲线 */
export function buildSmile(m: SmileInputs, conv: DeltaConv, wings = false, atm: AtmConv = "dns", bf: BfConv = "smile"): SmileModel | null {
  const base = [m.S, m.rd, m.rf, m.T, m.sigma, m.rr25, m.bf25];
  if (!base.every(Number.isFinite) || m.S <= 0 || m.T <= 0 || m.sigma <= 0) return null;
  const k: Marks = { m, conv, atm, wings: wings && Number.isFinite(m.rr10) && Number.isFinite(m.bf10) };
  if (bf === "smile") return calibrate(k, m.bf25);
  const smile = fromMarketStrangle(k);
  return smile && k.wings ? convertWings(k, smile) : smile;
}

/** 按货币对和期限的默认约定建微笑,页面之间共用时走这里 */
export function pairSmile(pair: string, m: SmileInputs, wings = false): SmileModel | null {
  const c = pairConv(pair);
  return buildSmile(m, defaultDelta(c, m.T), wings, c.atm, c.bf);
}
