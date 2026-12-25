/** L2 · 货币对约定注册表 + 计息基准
 *  方法论:所有"市场惯例"集中在这一张表,工具从这里取,不各自硬编码。
 *  加一个货币对 = 在 PAIRS 加一行,全部工具自动生效。
 */

import { isPA, type DeltaConv } from "./gk";

/** ATM 指哪个行权价:dns = 零 delta 跨式(离岸通行),atmf = 远期平值(银行间人民币外汇期权) */
export type AtmConv = "dns" | "atmf";
/** BF 报的是什么:market = 市场宽跨(两条腿同用 ATM + BF 定价,离岸经纪通行);smile = 两翼均值减 ATM(交易中心由 BF 直接推算 25Δ 两翼) */
export type BfConv = "market" | "smile";

export interface PairConvention {
  symbol: string;        // 如 "USDCNY"
  base: string;          // 外币(左)
  quote: string;         // 本币(右)
  pipFactor: number;     // 掉期点/点值放大倍数
  spotPrecision: number; // 即期报价小数位
  /** 切到这个货币对时的输入初值(示例,不是行情):即期、ATM、25Δ RR/BF、10Δ RR/BF(后五个单位 %) */
  init: { S: number; atm: number; rr25: number; bf25: number; rr10: number; bf10: number };
  delta: DeltaConv;      // 1 年以内报价用的 delta 约定
  atm: AtmConv;
  bf: BfConv;
  premiumAdjusted: boolean; // 权利金货币=外币 → PA delta
  deltaConvNote: string; // 一句话说明(提示用)
}

const pair = (
  symbol: string, pipFactor: number, spotPrecision: number,
  [S, sigma, rr25, bf25, rr10, bf10]: number[], delta: DeltaConv, deltaConvNote: string, atm: AtmConv = "dns", bf: BfConv = "market",
): PairConvention => ({
  symbol, base: symbol.slice(0, 3), quote: symbol.slice(3), pipFactor, spotPrecision,
  init: { S, atm: sigma, rr25, bf25, rr10, bf10 }, delta, atm, bf, premiumAdjusted: isPA(delta), deltaConvNote,
});

/** 依据:USDCNY 取外汇交易中心系统默认(chinamoney.com.cn/chinese/mgwhcphjy:Delta 默认 Forward Delta,ATM 默认 ATMF);G10 取 Reiswich–Wystup(2010)与 AFMA 2015 惯例;
 *  USDCNH、USDHKD:Reiswich–Wystup 指出含新兴市场货币的货币对一律用远期 delta;PA 是由“离岸成交的权利金绝大多数付美元”推出来的,
 *  成交前应与对手方确认。 */
export const PAIRS: PairConvention[] = [
  pair("USDCNY", 10000, 4, [7.2, 5.5, 0.8, 0.3, 1.5, 0.95], "forward", "银行间系统默认远期 delta、ATM 取远期,权利金付人民币", "atmf", "smile"),
  pair("USDCNH", 10000, 4, [7.21, 6, 0.9, 0.3, 1.7, 1], "pa-forward", "新兴市场货币用远期 delta,权利金多付美元所以用 PA,成交前先确认"),
  pair("EURUSD", 10000, 4, [1.08, 7.5, -0.3, 0.2, -0.55, 0.65], "spot", "权利金付美元,即期 delta"),
  pair("USDJPY", 100, 2, [155, 10, -1, 0.25, -1.9, 0.9], "pa-spot", "权利金付美元,PA delta"),
  pair("GBPUSD", 10000, 4, [1.27, 8, -0.5, 0.22, -0.9, 0.7], "spot", "权利金付美元,即期 delta"),
  pair("AUDUSD", 10000, 4, [0.66, 10, -0.7, 0.28, -1.3, 0.9], "spot", "权利金付美元,即期 delta"),
  pair("USDHKD", 10000, 4, [7.8, 1, -0.1, 0.12, -0.2, 0.4], "pa-forward", "新兴市场货币用远期 delta,权利金多付美元所以用 PA,成交前先确认"),
  { ...pair("CUSTOM", 10000, 4, [1, 10, 0, 0.25, 0, 0.8], "spot", "默认即期 delta", "dns", "smile"), base: "FOR", quote: "DOM" },
];

/** 各币种的利率初值(连续复利,示例,不是行情)。跟着币种走:切到 EURUSD 时美元利率仍是美元利率 */
const RATE: Record<string, number> = {
  USD: 0.043, CNY: 0.019, CNH: 0.02, EUR: 0.021, JPY: 0.005, GBP: 0.042, AUD: 0.039, HKD: 0.036,
};
export const initRate = (ccy: string): number => RATE[ccy] ?? 0.03;

export const CONVS: DeltaConv[] = ["spot", "forward", "pa-spot", "pa-forward"];
export const CONV_LABEL: Record<DeltaConv, string> = {
  spot: "即期 delta", forward: "远期 delta", "pa-spot": "PA 即期 delta", "pa-forward": "PA 远期 delta",
};
export const ATM_LABEL: Record<AtmConv, string> = { dns: "零 delta 跨式", atmf: "远期平值" };
export const BF_LABEL: Record<BfConv, string> = { market: "市场宽跨", smile: "两翼均值" };
/** 该货币对在这个期限的默认 delta 约定。1 年以内(含)随表,更长的用远期 delta:
 *  即期 delta 的上限是 e^(−rf·T),期限越长离 100% 越远,不同货币对之间没法比。
 *  界线放在 1.05:标准 1Y 遇上周末和假日最长有 376 天,仍算 1 年 */
export const defaultDelta = (c: PairConvention, T = 0): DeltaConv =>
  T <= 1.05 ? c.delta : c.premiumAdjusted ? "pa-forward" : "forward";

export function pairConv(symbol: string): PairConvention {
  return PAIRS.find((p) => p.symbol === symbol) ?? PAIRS[PAIRS.length - 1];
}

/** 计息基准:天数 → 年化因子 */
export type DayBasis = "ACT/365" | "ACT/360";
/** 货币市场(隔夜指数、同业存款)的天数基准;表外币种按 ACT/360。CNY 跟回购定盘利率(FR007)取 ACT/365,Shibor 是 ACT/360 */
const ACT365 = new Set(["CNY", "GBP", "AUD", "NZD", "CAD", "HKD", "SGD", "JPY", "KRW", "INR", "TWD", "FOR", "DOM"]);
export const mmBasis = (ccy: string): DayBasis => (ACT365.has(ccy) ? "ACT/365" : "ACT/360");
export function yearFrac(days: number, basis: DayBasis = "ACT/365"): number {
  return days / (basis === "ACT/365" ? 365 : 360);
}
/** 常用期限速查(交易日/日历日近似) */
export const TENORS: { label: string; days: number }[] = [
  { label: "1W", days: 7 }, { label: "2W", days: 14 }, { label: "1M", days: 30 },
  { label: "2M", days: 61 }, { label: "3M", days: 91 }, { label: "6M", days: 182 },
  { label: "9M", days: 273 }, { label: "1Y", days: 365 },
];
