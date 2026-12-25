/** L1 · 数字期权与触碰期权(GK 测度,闭式解)
 *  cash-or-nothing: 到期 S_T 越过 K 付 1 本币 → e^{-rd T}Φ(±d2)
 *  asset-or-nothing: 付 1 外币(价值 S_T) → S e^{-rf T}Φ(±d1)
 *  one-touch / no-touch: 首达概率(反射原理,含漂移),a = ln(H/S), ν = rd−rf−σ²/2
 *    P_hit = Φ(∓(a−νT)/σ√T) + e^{2νa/σ²}·Φ(∓(a+νT)/σ√T)
 *  赔付两个维度都要先和对手确认:何时付(到期 / 触碰即付)、付哪种货币(本币 / 外币)。
 *  不变量: OT+NT = e^{-rd T}; cashCall+cashPut = e^{-rd T}; S→H 时 OT→df;
 *          rd>0 时触碰即付 ≥ 到期付; DNT ≤ min(两侧 NT); 一侧障碍远去时 DNT→单边 NT。
 */
import { Phi, expPhi } from "./norm";
import { d12, gk, type CP } from "./gk";

export interface DigInputs { S: number; K: number; rd: number; rf: number; sigma: number; T: number; }

/** 现金数字(cash-or-nothing, 付 1 本币)。恰在行权价上到期按 ½ 计(两侧极限的平均) */
export function cashDigital(cp: CP, { S, K, rd, rf, sigma, T }: DigInputs): number {
  const [, d2] = d12(S, K, rd, rf, sigma, T);
  return Math.exp(-rd * T) * (cp === "call" ? Phi(d2) : Phi(-d2));
}

/** 资产数字(asset-or-nothing, 付 1 外币) */
export function assetDigital(cp: CP, { S, K, rd, rf, sigma, T }: DigInputs): number {
  const [d1] = d12(S, K, rd, rf, sigma, T);
  return S * Math.exp(-rf * T) * (cp === "call" ? Phi(d1) : Phi(-d1));
}

/** 到期数字按微笑定价。数字看涨 = −∂C/∂K,C 在每个行权价上用各自的波动率,所以比“把 σ(K) 代进公式”少一项 vega·∂σ/∂K;
 *  资产数字 = 看涨 + K·现金数字。传进来的波动率曲线要对 K 连续可导 */
export function smileDigital(cp: CP, m: Omit<DigInputs, "sigma">, vol: (K: number) => number, ccy: PayCcy = "dom"): number {
  const { S, K, rd, rf, T } = m, sigma = vol(K), q = { ...m, sigma }, h = K * Math.min(1e-3, 0.01 * sigma * Math.sqrt(T));
  const slope = (8 * (vol(K + h) - vol(K - h)) - (vol(K + 2 * h) - vol(K - 2 * h))) / (12 * h);
  const tilt = gk("call", q).vega * slope * (cp === "call" ? 1 : -1);
  const [x, max] = ccy === "dom" ? [cashDigital(cp, q) - tilt, Math.exp(-rd * T)] : [assetDigital(cp, q) - K * tilt, S * Math.exp(-rf * T)];
  return Math.min(Math.max(x, 0), max); // 微笑太陡时外推的翼上概率密度会变负,停在 0 和全额之间
}

/** 对数价格 x_t = νt + σW_t 在 [0,T] 内触及 a 的概率(连续监控)。
 *  指数项与尾部概率合并计算(expPhi):低波动高息差时 e^{2νa/σ²} 会上溢,直接相乘得到 NaN。 */
function firstPassage(a: number, nu: number, sigma: number, T: number): number {
  if (a === 0) return 1;
  const up = a > 0 ? 1 : -1;
  const v = sigma * Math.sqrt(T);
  if (v === 0) return up * nu * T >= Math.abs(a) ? 1 : 0; // 到期或零波动:路径是确定的
  return Phi((up * (nu * T - a)) / v) + expPhi((2 * nu * a) / (sigma * sigma), (up * (-a - nu * T)) / v);
}

/** 风险中性下 [0,T] 内触碰水平 H 的概率(连续监控) */
export function hitProbability(S: number, H: number, rd: number, rf: number, sigma: number, T: number): number {
  return firstPassage(Math.log(H / S), rd - rf - 0.5 * sigma * sigma, sigma, T);
}

export type PayTiming = "expiry" | "hit";
export type PayCcy = "dom" | "for";

/** E[e^{−rτ}·1(τ≤T)]:触碰即付 1 本币的现值 */
function hitDiscounted(a: number, nu: number, sigma: number, T: number, r: number): number {
  if (a === 0) return 1;
  const v = sigma * Math.sqrt(T), s2 = sigma * sigma;
  if (v === 0) return a * nu > 0 && a / nu <= T ? Math.exp((-r * a) / nu) : 0;
  const disc = nu * nu + 2 * r * s2;
  if (disc >= 0) {
    const m = Math.sqrt(disc), up = a > 0 ? 1 : -1, x = Math.abs(a);
    return expPhi((x * (up * nu - m)) / s2, (m * T - x) / v) + expPhi((x * (up * nu + m)) / s2, (-m * T - x) / v);
  }
  // 负利率下判别式可能为负(闭式解要用复数),改用分部积分:e^{−rT}P(T) + r∫e^{−rt}P(t)dt。
  // 代换 t = T·u² 把节点压向 t=0,那里 P(t) 起跳最陡
  const n = 400;
  let acc = 0;
  for (let i = 1; i <= n; i++) {
    const u = i / n, t = T * u * u, w = i === n ? 1 : i % 2 ? 4 : 2;
    acc += w * u * Math.exp(-r * t) * firstPassage(a, nu, sigma, t);
  }
  return Math.exp(-r * T) * firstPassage(a, nu, sigma, T) + (r * 2 * T * acc) / (3 * n);
}

/** one-touch:触碰过 H 则付 1 单位(默认:到期付、本币付),返回本币现值 */
export function oneTouch(
  S: number, H: number, rd: number, rf: number, sigma: number, T: number,
  timing: PayTiming = "expiry", ccy: PayCcy = "dom",
): number {
  const a = Math.log(H / S), half = 0.5 * sigma * sigma, b = rd - rf;
  if (timing === "hit") return (ccy === "dom" ? 1 : H) * hitDiscounted(a, b - half, sigma, T, rd); // 触碰时 1 外币恰值 H
  if (ccy === "dom") return Math.exp(-rd * T) * firstPassage(a, b - half, sigma, T);
  return S * Math.exp(-rf * T) * firstPassage(a, b + half, sigma, T); // 外币计价测度:漂移 +σ²
}

/** no-touch:全程未触碰 H 则到期付 1 单位(未触碰这件事到期才能确定,没有“触碰即付”) */
export function noTouch(
  S: number, H: number, rd: number, rf: number, sigma: number, T: number, ccy: PayCcy = "dom",
): number {
  const a = Math.log(H / S), half = 0.5 * sigma * sigma, b = rd - rf;
  return ccy === "dom"
    ? Math.exp(-rd * T) * (1 - firstPassage(a, b - half, sigma, T))
    : S * Math.exp(-rf * T) * (1 - firstPassage(a, b + half, sigma, T));
}

/** 双边不触碰概率:x_t = νt+σW_t 在 [0,T] 内始终留在 (l,u)。镜像级数,逐项解析积分 */
function stayInside(l: number, u: number, nu: number, sigma: number, T: number): number {
  if (Number.isNaN(l + u + nu + sigma + T)) return NaN; // 否则级数的项数也是 NaN,循环一次不跑,返回 0
  if (!(l < 0 && u > 0)) return 0;
  const v = sigma * Math.sqrt(T), Z = u - l;
  if (v === 0) return nu * T > l && nu * T < u ? 1 : 0;
  const s2 = sigma * sigma;
  // e^{νc/σ²}·P(l < x_T + c < u):以镜像点 c 为起点的一项
  const term = (c: number) => {
    const g = (nu * c) / s2, lo = (l - c - nu * T) / v, hi = (u - c - nu * T) / v;
    return lo > 0 ? expPhi(g, -lo) - expPhi(g, -hi) : expPhi(g, hi) - expPhi(g, lo);
  };
  // 换成正弦级数看,概率不超过约 2·exp(|ν|Z/σ² − (πv/Z)²/2 − ν²T/2σ²)。小到双精度的零就不用算:区间比波动窄得多时,镜像级数要加几百万项
  if ((Math.abs(nu) * Z) / s2 - 0.5 * ((Math.PI * v) / Z) ** 2 - (0.5 * nu * nu * T) / s2 < -745) return 0;
  const n = Math.ceil((8 * v + Math.abs(nu) * T) / (2 * Z)) + 1;
  let p = 0;
  for (let k = -n; k <= n; k++) p += term(2 * k * Z) - term(2 * l + 2 * k * Z);
  return Math.min(Math.max(p, 0), 1);
}

/** double-no-touch:全程留在 (L,U) 内则到期付 1 单位 */
export function doubleNoTouch(
  S: number, L: number, U: number, rd: number, rf: number, sigma: number, T: number, ccy: PayCcy = "dom",
): number {
  const l = Math.log(L / S), u = Math.log(U / S), half = 0.5 * sigma * sigma, b = rd - rf;
  return ccy === "dom"
    ? Math.exp(-rd * T) * stayInside(l, u, b - half, sigma, T)
    : S * Math.exp(-rf * T) * stayInside(l, u, b + half, sigma, T);
}
