/** 掉期点与抵补利率平价(CIP) —— 与《掉期点·中美利差·CIP专题》一致
 *  两种计息约定:连续复利 F = S·e^{(rd−rf)T} ;货币市场(单利) F = S·(1+rd·τd)/(1+rf·τf)
 *  掉期点 points = (F − S) × pipFactor ;隐含利差/基差由市场 F 反推。
 *  远期是价格,利率只是报法:全站用连续复利存利率,货币市场报价先换算再用,同一组参数只对应一个 F。
 */
import { yearFrac, type DayBasis } from "./conventions";

export type Compounding = "continuous" | "simple";

export function forwardRate(
  S: number, rd: number, rf: number, T: number, comp: Compounding = "simple",
): number {
  if (comp === "continuous") return S * Math.exp((rd - rf) * T);
  return (S * (1 + rd * T)) / (1 + rf * T);
}

export function swapPoints(S: number, F: number, pipFactor = 10000): number {
  return (F - S) * pipFactor;
}

/** 由市场远期反推隐含本币利率(给定 rf) */
export function impliedRd(S: number, F: number, rf: number, T: number, comp: Compounding = "simple"): number {
  if (comp === "continuous") return rf + Math.log(F / S) / T;
  return ((F / S) * (1 + rf * T) - 1) / T;
}

/** 由市场远期反推隐含外币利率(给定 rd) */
export function impliedRf(S: number, F: number, rd: number, T: number, comp: Compounding = "simple"): number {
  if (comp === "continuous") return rd - Math.log(F / S) / T;
  return ((S / F) * (1 + rd * T) - 1) / T;
}

/** 交叉货币基差:市场F隐含的 rd − 理论 rd(用无基差利率算) */
export function impliedBasis(
  S: number, Fmkt: number, rd: number, rf: number, T: number, comp: Compounding = "simple",
): number {
  return impliedRd(S, Fmkt, rf, T, comp) - rd;
}

/** 年化 carry(正=做多外币吃正 carry 的方向标注由 UI 解释) */
export function carry(rd: number, rf: number): number {
  return rd - rf;
}

/** 货币市场单利报价(各币种自己的天数基准)⇄ 连续复利(ACT/365):期末本息相同 */
export const simpleToCont = (r: number, days: number, basis: DayBasis): number => (Math.log1p(r * yearFrac(days, basis)) * 365) / days;
export const contToSimple = (c: number, days: number, basis: DayBasis): number => Math.expm1((c * days) / 365) / yearFrac(days, basis);

/** 交叉货币基差,按市场惯例报在非美元一侧:掉期隐含的该币种利率 − 该币种利率(连续复利)。
 *  报在美元一侧符号会反过来:EURUSD 里 USD 是本币,用 implied rd − rd 会把 −20bp 显示成 +20bp。 */
export function fxBasis(S: number, Fmkt: number, rd: number, rf: number, T: number, quote: string): { leg: "dom" | "for"; value: number } {
  const leg = quote === "USD" ? "for" : "dom", gap = Math.log(Fmkt / S) / T - (rd - rf);
  return { leg, value: leg === "dom" ? gap : -gap };
}
