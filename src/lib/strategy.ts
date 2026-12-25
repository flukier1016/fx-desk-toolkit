/** L2 · 多腿期权策略引擎:组合定价、净希腊字母、到期损益曲线
 *  预设(straddle/strangle/RR/butterfly/seagull)按 delta 或 DNS 出行权价。
 *  不变量:组合价格/希腊字母 = Σ qty_i × 单腿。
 */
import { gk, strikeFromDelta, atmStrike, dnsKind, type CP, type DeltaConv, type GKResult } from "./gk";
import type { AtmConv } from "./conventions";

export interface Leg { cp: CP; K: number; qty: number; sigma: number; label?: string; }
export interface Mkt { S: number; rd: number; rf: number; T: number; }

export interface StrategyResult {
  legs: { leg: Leg; r: GKResult }[];
  price: number;           // 净权利金(本币/1外币名义,买正卖负)
  deltaSpot: number; gamma: number; vegaPct: number; thetaDay: number;
}

export function priceStrategy(legs: Leg[], m: Mkt): StrategyResult {
  const rows = legs.map((leg) => ({ leg, r: gk(leg.cp, { S: m.S, K: leg.K, rd: m.rd, rf: m.rf, sigma: leg.sigma, T: m.T }) }));
  const sum = (f: (x: { leg: Leg; r: GKResult }) => number) => rows.reduce((a, x) => a + x.leg.qty * f(x), 0);
  return {
    legs: rows,
    price: sum((x) => x.r.price),
    deltaSpot: sum((x) => x.r.deltaSpot),
    gamma: sum((x) => x.r.gamma),
    vegaPct: sum((x) => x.r.vegaPct),
    thetaDay: sum((x) => x.r.thetaDay),
  };
}

/** 到期损益(含权利金): pnl(S_T) = Σ qty·intrinsic − 净权利金(终值口径不折现,教学近似) */
export function payoffCurve(legs: Leg[], m: Mkt, nPts = 121, width = 0.15): { S: number; pnl: number }[] {
  const prem = priceStrategy(legs, m).price;
  const out: { S: number; pnl: number }[] = [];
  for (let i = 0; i < nPts; i++) {
    const ST = m.S * (1 - width + (2 * width * i) / (nPts - 1));
    const intrinsic = legs.reduce((a, l) => a + l.qty * Math.max(l.cp === "call" ? ST - l.K : l.K - ST, 0), 0);
    out.push({ S: ST, pnl: intrinsic - prem });
  }
  return out;
}

/** 今日价值曲线:即期移动、其他不变时组合价值相对现在的变化 */
export function valueCurve(legs: Leg[], m: Mkt, spots: number[]): number[] {
  const now = priceStrategy(legs, m).price;
  return spots.map((S) => priceStrategy(legs, { ...m, S }).price - now);
}

export interface PayoffStats { breakevens: number[]; maxGain: number; maxLoss: number; }

/** 到期损益的盈亏平衡点与最大盈亏(本币 / 1 外币)。损益是 S_T 的分段线性函数,只需看行权价处的值和右端斜率;
 *  右端斜率 ≠ 0 时对应一侧无上限,记 ±Infinity */
export function payoffStats(legs: Leg[], m: Mkt): PayoffStats {
  const prem = priceStrategy(legs, m).price;
  const at = (x: number) => legs.reduce((a, l) => a + l.qty * Math.max(l.cp === "call" ? x - l.K : l.K - x, 0), 0) - prem;
  const xs = [0, ...new Set(legs.map((l) => l.K))].sort((a, b) => a - b), ys = xs.map(at);
  const net = legs.reduce((a, l) => a + (l.cp === "call" ? l.qty : 0), 0);
  const slope = Math.abs(net) > 1e-12 * legs.reduce((a, l) => a + Math.abs(l.qty), 0) ? net : 0; // 0.1 + 0.2 − 0.3 ≠ 0:浮点残差会造出一个天文数字的平衡点
  const last = ys.length - 1, eps = 1e-12 * Math.max(1, ...ys.map(Math.abs)), roots: number[] = [];
  const zero = (i: number) => (i > last ? slope === 0 : Math.abs(ys[i]) <= eps); // 最后一段看右端斜率
  for (let i = 0; i < xs.length; i++) {
    if (zero(i)) { if (i && !(zero(i - 1) && zero(i + 1))) roots.push(xs[i]); continue; } // 左右两段都恒为零(买卖同一张)不是平衡点,即期 = 0 也不是
    if (i + 1 < xs.length && ys[i] * ys[i + 1] < 0 && Math.abs(ys[i + 1]) > eps) roots.push(xs[i] + ((xs[i + 1] - xs[i]) * ys[i]) / (ys[i] - ys[i + 1]));
  }
  if (ys[last] * slope < 0 && Math.abs(ys[last]) > eps) roots.push(xs[last] - ys[last] / slope);
  return {
    breakevens: roots, maxGain: slope > 0 ? Infinity : Math.max(...ys), maxLoss: slope < 0 ? -Infinity : Math.min(...ys),
  };
}

export type PresetId = "straddle" | "strangle25" | "rr25" | "butterfly25" | "seagull";

/** 预设策略:按该货币对的 delta 与 ATM 约定出腿。anchors 是微笑页的三个锚点;给了就用它们的行权价,没给就都按同一个 σ 反解。
 *  25Δ 要用那一点自己的 σ 反解,拿 ATM σ 代替,行权价会偏:USDCNY 3M 的 25Δ 看涨是 7.2937 而不是 7.3117 */
export function preset(id: PresetId, m: Mkt, sigma: number, conv: DeltaConv = "spot", atm: AtmConv = "dns", anchors?: { label: string; strike: number }[]): Leg[] {
  const at = (label: string, solve: () => number) => anchors?.find((r) => r.label === label)?.strike ?? solve();
  const Katm = at("ATM", () => atmStrike(atm === "atmf" ? "atmf" : dnsKind(conv), m.S, m.rd, m.rf, sigma, m.T));
  const K25c = at("25ΔC", () => strikeFromDelta("call", 0.25, m.S, m.rd, m.rf, sigma, m.T, conv));
  const K25p = at("25ΔP", () => strikeFromDelta("put", 0.25, m.S, m.rd, m.rf, sigma, m.T, conv));
  switch (id) {
    case "straddle":
      return [
        { cp: "call", K: Katm, qty: 1, sigma, label: "买 Call @ATM" },
        { cp: "put", K: Katm, qty: 1, sigma, label: "买 Put @ATM" },
      ];
    case "strangle25":
      return [
        { cp: "call", K: K25c, qty: 1, sigma, label: "买 25ΔC" },
        { cp: "put", K: K25p, qty: 1, sigma, label: "买 25ΔP" },
      ];
    case "rr25":
      return [
        { cp: "call", K: K25c, qty: 1, sigma, label: "买 25ΔC" },
        { cp: "put", K: K25p, qty: -1, sigma, label: "卖 25ΔP" },
      ];
    case "butterfly25":
      return [
        { cp: "call", K: K25c, qty: 1, sigma, label: "买 25ΔC" },
        { cp: "put", K: K25p, qty: 1, sigma, label: "买 25ΔP" },
        { cp: "call", K: Katm, qty: -1, sigma, label: "卖 Call @ATM" },
        { cp: "put", K: Katm, qty: -1, sigma, label: "卖 Put @ATM" },
      ];
    case "seagull": // 买 call spread + 卖 put:客户成本减免型
      return [
        { cp: "call", K: Katm, qty: 1, sigma, label: "买 Call @ATM" },
        { cp: "call", K: K25c, qty: -1, sigma, label: "卖 25ΔC" },
        { cp: "put", K: K25p, qty: -1, sigma, label: "卖 25ΔP" },
      ];
  }
}
