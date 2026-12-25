/** L2 · 无本金交割远期(NDF):报价为每 1 美元多少当地货币,全部用美元结算。
 *  结算额 = ±名义 ×(1 − 约定价 ÷ 定盘价);E[1/定盘价] 在美元远期测度下等于 1/F,所以估值不需要波动率。
 */
import { mmBasis, yearFrac, type DayBasis } from "./conventions";

export interface NdfCcy { ccy: string; name: string; fixing: string; basis: DayBasis; prec: number; init: { S: number; F: number; usd: number }; }
/** init 是示例,不是行情。定盘来源取自 ISDA/EMTA 各币种 NDF 模板;韩元换算法见 ISDA 公告 isda.org/2026/12/11/krw-kftc18-krw02-methodology-change */
export const NDF_CCYS: NdfCcy[] = ([
  { ccy: "CNY", name: "人民币", fixing: "CNY01(SAEC):人民币中间价,北京时间 9:15", prec: 4, init: { S: 7.2, F: 7.157, usd: 0.043 } },
  { ccy: "KRW", name: "韩元", fixing: "KRW02(KFTC18):2027-01-01 起取首尔时间 15:57:30 到 16:02:30 的时间加权均价,此前是 9:00 到 15:30 的成交量加权均价", prec: 2, init: { S: 1400, F: 1394, usd: 0.043 } },
  { ccy: "TWD", name: "新台币", fixing: "TWD03(TAIFX1):台北时间约 11:00", prec: 3, init: { S: 32, F: 31.78, usd: 0.043 } },
  { ccy: "INR", name: "印度卢比", fixing: "INR01(FBIL):孟买时间约 13:30", prec: 4, init: { S: 86, F: 86.4, usd: 0.043 } },
] as Omit<NdfCcy, "basis">[]).map((x) => ({ ...x, basis: mmBasis(x.ccy) }));

/** 由 NDF 反推当地货币收益率(货币市场单利) */
export function ndfYield(S: number, F: number, usd: number, days: number, basis: DayBasis): number {
  return ((F / S) * (1 + usd * yearFrac(days, "ACT/360")) - 1) / yearFrac(days, basis);
}
/** 反过来:给定两边利率的公允 NDF */
export function ndfFair(S: number, local: number, usd: number, days: number, basis: DayBasis): number {
  return (S * (1 + local * yearFrac(days, basis))) / (1 + usd * yearFrac(days, "ACT/360"));
}
/** 到期按定盘价结算的美元金额,side = 1 买美元、−1 卖美元 */
export const ndfSettle = (side: 1 | -1, notional: number, K: number, fix: number): number => side * notional * (1 - K / fix);
/** 定盘前的美元现值,F 为同一起息日的现行 NDF */
export const ndfValue = (side: 1 | -1, notional: number, K: number, F: number, usd: number, days: number): number =>
  ndfSettle(side, notional, K, F) / (1 + usd * yearFrac(days, "ACT/360"));
/** 两个市场(如 NDF 与境内可交割远期)的年化价差:正数表示前者的当地货币收益率更高 */
export const yieldGap = (F1: number, F2: number, S: number, usd: number, days: number, basis: DayBasis): number =>
  ndfYield(S, F1, usd, days, basis) - ndfYield(S, F2, usd, days, basis);
/** 当地货币收益率减美元利率:先把美元利率从 ACT/360 折到同一个天数基准 */
export const yieldSpread = (local: number, usd: number, basis: DayBasis): number => local - (usd * yearFrac(360, "ACT/360")) / yearFrac(360, basis);
