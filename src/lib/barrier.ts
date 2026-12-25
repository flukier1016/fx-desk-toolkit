/** 障碍期权(连续监控闭式解, 反射/镜像法)+ BGK 离散监控修正
 *  与《完整版》§14 一致:敲出 = 香草 − (B/S)^{2λ−2}·镜像香草 ; in–out 平价 ; BGK 平移。
 *  实现采用 Reiner–Rubinstein 标准分解(A/B/C/D 块 + rebate 的 E/F 块),支持 8 种(上下 × 敲入/敲出 × call/put)。
 *  敲入和敲出各走各的分解,不互相用平价倒推;否则“KI+KO=香草”只是恒真式,查不出错。
 */
import { expPhi } from "./norm";
import { gk, gkPrice, fwd, type CP } from "./gk";
import { oneTouch, noTouch } from "./digital";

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

/** BGK 离散监控修正:把 B 沿“远离现价”方向平移 exp(±0.5826·σ√Δt) */
export function bgkAdjustedBarrier(B: number, S: number, sigma: number, T: number, mObs: number): number {
  const shift = Math.exp(BGK_BETA * sigma * Math.sqrt(T / Math.max(mObs, 1)));
  return B < S ? B / shift : B * shift;
}

export function barrierPrice(
  cp: CP, ud: UpDown, io: InOut, c: BarrierCtx,
  discreteObs?: number, // 传入观察次数则做 BGK 修正
): number {
  const B = discreteObs && discreteObs > 0 && !touched(ud, c.S, c.B)
    ? bgkAdjustedBarrier(c.B, c.S, c.sigma, c.T, discreteObs)
    : c.B;
  const cc = { ...c, B };
  return io === "in" ? knockIn(cp, ud, cc) : knockOut(cp, ud, cc);
}

export interface BarrierGreeks { price: number; delta: number; gamma: number; vegaPct: number; }

/** 差分希腊字母。即期步长取 S 的万分之一,低波动短期限时不超过一个标准差的 2%;差分点越过障碍会把“已敲出”的价格混进来,
 *  离障碍太近时步长缩到距离的一半 */
export function barrierGreeks(cp: CP, ud: UpDown, io: InOut, c: BarrierCtx, discreteObs?: number): BarrierGreeks {
  if (touched(ud, c.S, c.B)) { // 已经触碰:敲出不再有风险,敲入就是香草
    const g = gk(cp, c), live = io === "in" ? 1 : 0;
    return { price: barrierPrice(cp, ud, io, c), delta: live * g.deltaSpot, gamma: live && g.gamma, vegaPct: live * g.vegaPct };
  }
  const f = (S: number, sigma = c.sigma) => {
    // 离散监控的障碍平移只跟初始现价的方向有关,差分时不能让它随 S 换边
    const B = discreteObs ? bgkAdjustedBarrier(c.B, c.S, sigma, c.T, discreteObs) : c.B;
    return barrierPrice(cp, ud, io, { ...c, S, sigma, B });
  };
  const eff = discreteObs ? bgkAdjustedBarrier(c.B, c.S, c.sigma, c.T, discreteObs) : c.B;
  const gap = Math.abs(eff - c.S);
  const sd = c.S * c.sigma * Math.sqrt(c.T);
  const h = Math.min(c.S * 1e-4, sd > 0 ? 0.02 * sd : Infinity, gap > 0 ? gap / 2 : Infinity), dv = Math.min(1e-4, c.sigma / 2);
  const p0 = f(c.S), up = f(c.S + h), dn = f(c.S - h);
  return {
    price: p0, delta: (up - dn) / (2 * h), gamma: h < 2e-7 * c.S ? NaN : (up - 2 * p0 + dn) / (h * h), // 几乎贴在障碍上:二阶差分只剩舍入噪声,不给数
    vegaPct: ((f(c.S, c.sigma + dv) - f(c.S, c.sigma - dv)) / (2 * dv)) * 0.01,
  };
}
