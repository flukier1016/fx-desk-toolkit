/** L2 · 日历日运算。一天用“该日 UTC 零点的毫秒数”表示,与时区和夏令时无关(clock.ts 同一口径) */
export const DAY = 86_400_000;

/** "2026-12-25" → 毫秒;格式不对或日期不存在(如 2 月 30 日)返回 NaN */
export function parseIso(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return NaN;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return toIso(t) === s ? t : NaN;
}
/** 超出 Date 能表示的范围(约 ±27 万年)也返回空串,不抛异常 */
export const toIso = (day: number): string => (Math.abs(day) <= 8.64e15 ? new Date(day).toISOString().slice(0, 10) : "");
export const addDays = (day: number, n: number): number => day + n * DAY;
export const diffDays = (from: number, to: number): number => Math.round((to - from) / DAY);
/** 0 = 周日 … 6 = 周六 */
export const weekday = (day: number): number => new Date(day).getUTCDay();
export const isWeekend = (day: number): boolean => { const w = weekday(day); return w === 0 || w === 6; };
/** from 之后到 to 为止(含 to)有几个周六周日。用除法算,隔几百年也不用逐日数 */
export const weekendDays = (from: number, to: number): number => {
  const upTo = (day: number) => { const n = day / DAY - 2, week = Math.floor(n / 7); return 2 * week + Math.min(2, n - 7 * week + 1); }; // 1970-01-03 是周六
  return upTo(to) - upTo(from);
};
export const daysInMonth = (year: number, month0: number): number => new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();

/** 加 n 个月,目标月没有这一天就取月末(1 月 31 日 + 1 个月 = 2 月 28/29 日) */
export function addMonths(day: number, n: number): number {
  const d = new Date(day), total = d.getUTCFullYear() * 12 + d.getUTCMonth() + n;
  const y = Math.floor(total / 12), m = total - y * 12;
  return Date.UTC(y, m, Math.min(d.getUTCDate(), daysInMonth(y, m)));
}
/** 用户所在时区的今天 */
export function today(now = new Date()): number { return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()); }
