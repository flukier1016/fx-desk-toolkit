/** Garman–Kohlhagen 外汇期权定价与希腊字母
 *  约定:S=即期(1外币=S本币, 直接标价), rd=本币连续复利, rf=外币连续复利, σ=年化波动率, T=年
 *  价格以本币计价、每 1 单位外币名义。
 *  公式与《随机分析与FX定价·完整版》§10–11 逐条对齐。
 */
import { Phi, phi, PhiInv } from "./norm";

export type CP = "call" | "put";

export interface GKInputs { S: number; K: number; rd: number; rf: number; sigma: number; T: number; }

export interface GKResult {
  price: number; forward: number; d1: number; d2: number;
  deltaSpot: number;      // e^{-rf T}Φ(±d1)
  deltaFwd: number;       // Φ(±d1)
  deltaPA: number;        // premium-adjusted spot delta = ±(K/S)e^{-rd T}Φ(±d2)
  deltaPAFwd: number;     // premium-adjusted forward delta = ±(K/F)Φ(±d2) = deltaPA·e^{rf T}
  gamma: number;          // ∂²V/∂S²
  vega: number;           // ∂V/∂σ (per 1.00 vol)
  vegaPct: number;        // per 1% vol
  thetaYear: number;      // 日历 θ, per year
  thetaDay: number;       // per calendar day (/365)
  rhoD: number; rhoF: number;
}

export function fwd(S: number, rd: number, rf: number, T: number): number {
  return S * Math.exp((rd - rf) * T);
}

/** d1、d2。σ√T → 0(到期或零波动)时取极限:F>K → +∞,F<K → −∞,F=K → 0 */
export function d12(S: number, K: number, rd: number, rf: number, sigma: number, T: number): [number, number] {
  const v = sigma * Math.sqrt(T);
  const m = Math.log(S / K) + (rd - rf) * T;
  if (v === 0) { const d = m > 0 ? Infinity : m < 0 ? -Infinity : m; return [d, d]; }
  const d1 = m / v + 0.5 * v;
  return [d1, d1 - v];
}

export function gkPrice(cp: CP, { S, K, rd, rf, sigma, T }: GKInputs): number {
  if (T <= 0 || sigma <= 0) { // 到期支付/退化
    const F = fwd(S, rd, rf, Math.max(T, 0));
    const intr = cp === "call" ? Math.max(F - K, 0) : Math.max(K - F, 0);
    return Math.exp(-rd * Math.max(T, 0)) * intr;
  }
  const [d1, d2] = d12(S, K, rd, rf, sigma, T);
  const df = Math.exp(-rd * T), ff = Math.exp(-rf * T);
  return Math.max(cp === "call"
    ? S * ff * Phi(d1) - K * df * Phi(d2)
    : K * df * Phi(-d2) - S * ff * Phi(-d1), 0); // 极深虚值时两项相减会留下 −1e-323 之类的舍入负数
}

export function gk(cp: CP, inp: GKInputs): GKResult {
  const { S, K, rd, rf, sigma, T } = inp;
  const [d1, d2] = d12(S, K, rd, rf, sigma, T);
  const sqT = Math.sqrt(T);
  const df = Math.exp(-rd * T), ff = Math.exp(-rf * T);
  const sign = cp === "call" ? 1 : -1;
  const Nd1 = sign * Phi(sign * d1), Nd2 = sign * Phi(sign * d2);
  const v = sigma * sqT;
  const dens = ff * phi(d1);            // 到期非平值时为 0,下面的除法只在 v>0 时做
  const pin = v === 0 && d1 === 0;      // 恰在行权价上到期:gamma 是 Dirac 尖峰
  const gamma = v > 0 ? dens / (S * v) : pin ? Infinity : v === 0 ? 0 : NaN;
  const vega = S * dens * sqT;
  const decay = v > 0 ? (S * dens * sigma) / (2 * sqT) : pin && sigma > 0 ? Infinity : v === 0 ? 0 : NaN;
  const deltaPA = (K / S) * df * Nd2;   // = deltaSpot − price/S(恒等式,测试校验)
  const thetaYear = -decay + rf * S * ff * Nd1 - rd * K * df * Nd2;
  return {
    price: gkPrice(cp, inp), forward: fwd(S, rd, rf, T), d1, d2,
    deltaSpot: ff * Nd1, deltaFwd: Nd1, deltaPA, deltaPAFwd: deltaPA / ff,
    gamma, vega, vegaPct: vega / 100,
    thetaYear, thetaDay: thetaYear / 365,
    rhoD: T * K * df * Nd2, rhoF: -T * S * ff * Nd1,
  };
}

/** Delta 约定 */
export type DeltaConv = "spot" | "forward" | "pa-spot" | "pa-forward";
export const isPA = (conv: DeltaConv): boolean => conv === "pa-spot" || conv === "pa-forward";

/** 按指定约定取 delta(带符号) */
export function deltaIn(conv: DeltaConv, g: GKResult): number {
  switch (conv) {
    case "spot": return g.deltaSpot;
    case "forward": return g.deltaFwd;
    case "pa-spot": return g.deltaPA;
    case "pa-forward": return g.deltaPAFwd;
  }
}

/** PA call delta (K/F)Φ(d2) 对 K 先升后降;返回峰值处的 d2,即 v·Φ(d2) = φ(d2) 的唯一根 */
function paCallPeakD2(v: number): number {
  let lo = -40, hi = 40;
  for (let i = 0; i < 200 && hi - lo > 1e-15 * Math.max(1, Math.abs(lo)); i++) {
    const m = 0.5 * (lo + hi);
    if (v * Phi(m) < phi(m)) lo = m; else hi = m;
  }
  return 0.5 * (lo + hi);
}

/** 由 delta 反解行权价 K。delta 输入用绝对值, cp 指明方向;不可达(含 σ√T=0)返回 NaN。
 *  spot/forward 有闭式解;PA 两种约定 K 出现在两侧,在单调区间内二分。
 *  PA call 取峰值右支(较高 K),这是市场惯例;PA put 的 |Δ| 可以大于 1。
 */
export function strikeFromDelta(
  cp: CP, delta: number, S: number, rd: number, rf: number, sigma: number, T: number,
  conv: DeltaConv,
): number {
  const F = fwd(S, rd, rf, T);
  const v = sigma * Math.sqrt(T);
  // spot 类约定先除以外币贴现因子,统一到 forward 口径
  const dF = conv === "spot" || conv === "pa-spot" ? delta * Math.exp(rf * T) : delta;
  if (!(dF > 0) || !(v > 0) || !Number.isFinite(F)) return NaN;
  const sign = cp === "call" ? 1 : -1;
  if (!isPA(conv)) return dF < 1 ? F * Math.exp(-sign * PhiInv(dF) * v + 0.5 * v * v) : NaN;

  // 以 k = ln(K/F) 为未知数:|Δ_pa,fwd| = e^k·Φ(±d2), d2 = −k/v − v/2
  const f = (k: number) => Math.exp(k) * Phi(sign * (-k / v - 0.5 * v)) - dF;
  let lo: number, hi: number;
  if (cp === "call") {
    lo = -paCallPeakD2(v) * v - 0.5 * v * v;
    if (f(lo) < 0) return NaN;                       // 超过 PA call 能达到的最大 delta
    hi = lo + v;
    for (let i = 0; i < 200 && f(hi) > 0; i++) hi += v * (i + 1);
  } else {
    lo = -v; hi = Math.max(v, Math.log(dF) + v);
    for (let i = 0; i < 200 && f(lo) > 0; i++) lo -= v * (i + 1);
    for (let i = 0; i < 200 && f(hi) < 0; i++) hi += v * (i + 1);
  }
  for (let i = 0; i < 200; i++) {
    const m = 0.5 * (lo + hi);
    if (m === lo || m === hi) break;
    if ((f(m) > 0) === (cp === "call")) lo = m; else hi = m;
  }
  return F * Math.exp(0.5 * (lo + hi));
}

/** ATM 约定对应的行权价 */
export function atmStrike(kind: "atmf" | "dns" | "dns-pa", S: number, rd: number, rf: number, sigma: number, T: number): number {
  const F = fwd(S, rd, rf, T);
  const v2 = 0.5 * sigma * sigma * T;
  if (kind === "atmf") return F;
  if (kind === "dns") return F * Math.exp(v2);   // 零 delta 跨式(pips)
  return F * Math.exp(-v2);                       // 零 delta 跨式(premium-adjusted)
}

/** 与 delta 约定配套的零 delta 跨式口径:PA 货币对的 ATM 在远期下方,不能套用 pips 版 */
export const dnsKind = (conv: DeltaConv): "dns" | "dns-pa" => (isPA(conv) ? "dns-pa" : "dns");

/** ── v3 扩展:二阶交叉希腊字母 + 隐含波动率 ── */

/** vanna = ∂²V/∂S∂σ(call/put 相同): −e^{−rf T}·φ(d1)·d2/σ */
export function vanna({ S, K, rd, rf, sigma, T }: GKInputs): number {
  const [d1, d2] = d12(S, K, rd, rf, sigma, T);
  if (!Number.isFinite(d1)) return Number.isNaN(d1) ? NaN : 0; // 到期非平值
  return (-Math.exp(-rf * T) * phi(d1) * d2) / sigma;
}

/** volga = ∂²V/∂σ²(call/put 相同): vega·d1·d2/σ */
export function volga({ S, K, rd, rf, sigma, T }: GKInputs): number {
  const [d1, d2] = d12(S, K, rd, rf, sigma, T);
  if (!Number.isFinite(d1)) return Number.isNaN(d1) ? NaN : 0;
  return (S * Math.exp(-rf * T) * phi(d1) * Math.sqrt(T) * d1 * d2) / sigma;
}

/** 隐含波动率。无解(低于内在值、达到上界、T ≤ 0、输入缺失)返回 NaN;恰为内在值返回 0。
 *  实值期权先用平价换成虚值一侧再解:虚值价才携带波动率信息,实值价的有效数字全被内在值占掉。
 *  求根是带括号的 Newton:落在括号外或收敛变慢就退回二分,不设 σ 上限。
 */
export function impliedVol(cp: CP, price: number, S: number, K: number, rd: number, rf: number, T: number): number {
  if (!(T > 0) || !(S > 0) || !(K > 0) || ![price, rd, rf].every(Number.isFinite)) return NaN;
  const pvS = S * Math.exp(-rf * T), pvK = K * Math.exp(-rd * T);
  const sign = cp === "call" ? 1 : -1;
  const intr = Math.max(sign * (pvS - pvK), 0);
  const upper = cp === "call" ? pvS : pvK;
  const eps = 4 * Number.EPSILON * Math.max(pvS, pvK); // 价格自身的舍入噪声
  if (price < intr - eps || price >= upper) return NaN;
  const otm: CP = pvS >= pvK ? "put" : "call";
  const target = otm === cp ? price : price - intr;
  if (target <= (intr > 0 ? eps : 0)) return 0;

  const f = (sig: number) => gkPrice(otm, { S, K, rd, rf, sigma: sig, T }) - target;
  const sq = Math.sqrt(T);
  let lo = 0, hi = Math.max(Math.sqrt(2 * Math.abs(Math.log(pvS / pvK))) / sq, 0.1); // 拐点:从这里 Newton 单调收敛
  let sig = hi;
  while (f(hi) < 0) { lo = hi; hi *= 2; if (hi * sq > 80) return NaN; }
  for (let i = 0; i < 200; i++) {
    const y = f(sig);
    if (y === 0) return sig;
    if (y < 0) lo = Math.max(lo, sig); else hi = Math.min(hi, sig);
    const [d1] = d12(S, K, rd, rf, sig, T);
    let next = sig - y / (pvS * phi(d1) * sq);
    if (!(next > lo && next < hi)) next = 0.5 * (lo + hi);
    if (Math.abs(next - sig) <= 1e-15 * sig) return next;
    sig = next;
  }
  return sig;
}
