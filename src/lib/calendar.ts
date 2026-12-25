/** L2 · 起息日、标准期限日、期权到期日,以及零散日期(broken date)的掉期点插值。假日表在 holidays.ts。
 *
 *  即期:美元假日落在 T+1 不影响计数,落在交割日才顺延;非美元一侧的假日在 T+1 也不计数。交叉盘的 T+1 要避开两边的假日,
 *  也不在美元假日交割(I. J. Clark,《Foreign Exchange Option Pricing》2011,1.4 节)。
 *  远期:1 个月以内顺延(following);1 个月起修正顺延(modified following),即期是当月最后营业日则落在目标月最后营业日(end-end)。
 *  期权:按周的从交易日数 7 的倍数得到期日;按月的先定交割日,再找“即期日正好是它”的那天。境内按周的也从交割日倒推。
 *        假日照样可以到期,只有周末和 1 月 1 日不行;境内要在交易中心行权,还得避开人民币假日。
 *        境内的算法见外汇交易中心《产品指南(外汇市场)》V4.3(2025 年 4 月)外汇期权部分,里面两个美元人民币的例子都对得上。
 */
import { addDays, addMonths, isWeekend, parseIso, toIso } from "./dates";
import { HOLIDAYS, HOLIDAY_END, HOLIDAY_START } from "./holidays";

const SETS = new Map(Object.entries(HOLIDAYS).map(([ccy, days]) => [ccy, new Set(days.split(" ").map(parseIso))]));
const source = (ccy: string) => (ccy === "CNH" ? "HKD" : ccy); // CNH 在香港交收,按香港假日
export const hasCalendar = (ccy: string): boolean => SETS.has(source(ccy));
export const isHoliday = (ccy: string, day: number): boolean => SETS.get(source(ccy))?.has(day) ?? false;
/** 假日表只覆盖一段时间;超出时日期仍按周末规则给出,但要提醒使用者 */
export const inCoverage = (day: number): boolean => day >= parseIso(HOLIDAY_START) && day <= parseIso(HOLIDAY_END);

export interface PairCal { ccys: string[]; lag: 1 | 2; onshore: boolean; }
const LAG1 = new Set(["USDCAD", "USDTRY", "USDPHP", "USDRUB"]);
export function pairCal(base: string, quote: string): PairCal {
  const known = [base, quote].filter(hasCalendar);
  return { ccys: known.length ? [...new Set([...known, "USD"])] : [], lag: LAG1.has(base + quote) ? 1 : 2, onshore: quote === "CNY" };
}

/** 能否作为交割日:非周末,两边货币和美元都开门 */
export const isGood = (day: number, cal: PairCal): boolean => !isWeekend(day) && !cal.ccys.some((c) => isHoliday(c, day));
const roll = (day: number, cal: PairCal, step: 1 | -1): number => { while (!isGood(day, cal)) day = addDays(day, step); return day; };
export const nextGood = (day: number, cal: PairCal): number => roll(addDays(day, 1), cal, 1);

export function spotDate(trade: number, cal: PairCal): number {
  let day = trade;
  for (let left: number = cal.lag; left > 0;) {
    day = addDays(day, 1);
    if (isWeekend(day)) continue;
    if (cal.ccys.some((c) => isHoliday(c, day) && (left === 1 || c !== "USD"))) continue;
    left--;
  }
  return day;
}

export interface Tenor { label: string; n: number; unit: "W" | "M"; }
export const FWD_TENORS: Tenor[] = [
  ...[1, 2, 3].map((n): Tenor => ({ label: `${n}W`, n, unit: "W" })),
  ...[1, 2, 3, 4, 5, 6, 9].map((n): Tenor => ({ label: `${n}M`, n, unit: "M" })),
  { label: "1Y", n: 12, unit: "M" },
];

const month = (day: number) => toIso(day).slice(0, 7);
const lastGood = (day: number, cal: PairCal) => { // 当月最后一个可交割日
  const next = addMonths(day, 1), first = parseIso(`${month(next)}-01`);
  return roll(addDays(first, -1), cal, -1);
};
export function tenorDate(spot: number, t: Tenor, cal: PairCal): number {
  if (!Number.isFinite(spot)) return NaN;
  if (t.unit === "W") return roll(addDays(spot, 7 * t.n), cal, 1);
  const target = addMonths(spot, t.n);
  if (spot === lastGood(spot, cal)) return lastGood(target, cal);
  const f = roll(target, cal, 1);
  return month(f) === month(target) ? f : roll(target, cal, -1);
}

const canExpire = (day: number, cal: PairCal) => !isWeekend(day) && !toIso(day).endsWith("-01-01") && !(cal.onshore && isHoliday("CNY", day));
export function optionDates(trade: number, t: Tenor, cal: PairCal): { expiry: number; delivery: number } {
  if (!Number.isFinite(trade)) return { expiry: NaN, delivery: NaN };
  if (t.unit === "W" && !cal.onshore) {
    let expiry = addDays(trade, 7 * t.n);
    while (!canExpire(expiry, cal)) expiry = addDays(expiry, 1);
    return { expiry, delivery: spotDate(expiry, cal) };
  }
  const delivery = tenorDate(spotDate(trade, cal), t, cal);
  let expiry = addDays(delivery, -1);
  while (!canExpire(expiry, cal) || spotDate(expiry, cal) > delivery) expiry = addDays(expiry, -1); // 用 > 不用 !==:唯一对得上的那天可能正好是 1 月 1 日
  return { expiry, delivery };
}

/** 掉期点节点:pts 是该起息日远期相对即期的点数,即期日为 0,即期之前为 −TN、−(ON+TN) */
export interface PointNode { label: string; day: number; pts: number; }
/** 零散日期:相邻两个标准日之间按天数线性插值(市场通行做法)。超出范围返回 null,不外推 */
export function interpPoints(nodes: PointNode[], day: number): { pts: number; lo: PointNode; hi: PointNode } | null {
  const xs = nodes.filter((n) => Number.isFinite(n.day) && Number.isFinite(n.pts)).sort((a, b) => a.day - b.day);
  const i = xs.findIndex((n) => n.day >= day);
  if (i < 0 || (i === 0 && xs[0].day !== day)) return null;
  const hi = xs[i], lo = hi.day === day ? hi : xs[i - 1];
  return { pts: lo === hi ? hi.pts : lo.pts + ((hi.pts - lo.pts) * (day - lo.day)) / (hi.day - lo.day), lo, hi };
}
