/** L2 · 外汇时钟引擎:交易时段与关键时点,由各地时区换算成北京时间
 *  只写“当地几点”,夏令时交给运行环境自带的 IANA 时区库(Intl)。写死北京时间的话,
 *  每年 11 月到次年 3 月伦敦和纽约会错一小时,3 月和 11 月各有几周两地还不同步。
 *  不变量:时段长度与季节无关;固定时区(上海、东京)的时点全年不动;周末没有任何时段。
 */
const MIN = 60_000, DAY = 86_400_000, BJ = 8 * 60 * MIN;

const formatters = new Map<string, Intl.DateTimeFormat>();
/** 某时刻在 tz 的挂钟读数,以“当作 UTC 解读”的毫秒数返回 */
function wallClock(tz: string, at: number): number {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
    });
    formatters.set(tz, f);
  }
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(at)) if (p.type !== "literal") o[p.type] = Number(p.value);
  return Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute);
}

/** 当地某日的挂钟时间 → 时刻(毫秒)。day 为该日 0 点按 UTC 解读的毫秒数;换两次偏移以跨过夏令时切换 */
export function zonedTime(tz: string, day: number, minutes: number): number {
  const wall = day + minutes * MIN;
  const offset = (t: number) => wallClock(tz, t) - Math.floor(t / MIN) * MIN;
  return wall - offset(wall - offset(wall));
}

const dayOf = (ms: number) => Math.floor(ms / DAY) * DAY;
const weekday = (day: number) => new Date(day).getUTCDay();
/** 北京日历日(以 UTC 0 点毫秒表示)与该日内的小时数 */
export const beijingDay = (at: number) => dayOf(at + BJ);
export const beijingHour = (at: number) => ((at + BJ) % DAY) / (60 * MIN);

export interface Session { id: string; name: string; tz: string; open: number; close: number; } // open/close:当地分钟数
export const SESSIONS: Session[] = [
  { id: "SYD", name: "悉尼", tz: "Australia/Sydney", open: 7 * 60, close: 16 * 60 },
  { id: "TYO", name: "东京", tz: "Asia/Tokyo", open: 9 * 60, close: 18 * 60 },
  { id: "LDN", name: "伦敦", tz: "Europe/London", open: 8 * 60, close: 17 * 60 },
  { id: "NYC", name: "纽约", tz: "America/New_York", open: 8 * 60, close: 17 * 60 },
];

export interface Span { from: number; to: number; }
/** 与 [from, to) 相交的全部时段(只含当地周一至周五) */
export function sessionSpans(s: Session, from: number, to: number): Span[] {
  const out: Span[] = [];
  for (let d = dayOf(from) - DAY; d <= dayOf(to) + DAY; d += DAY) {
    if (weekday(d) % 6 === 0) continue;
    const a = zonedTime(s.tz, d, s.open), b = zonedTime(s.tz, d, s.close);
    if (b > from && a < to) out.push({ from: a, to: b });
  }
  return out;
}

/** 某北京日里该时段占用的小时区间,用于画 0 至 24 点的时间带 */
export function sessionBands(s: Session, bjDay: number): Span[] {
  const start = bjDay - BJ;
  return sessionSpans(s, start, start + DAY).map((x) => ({
    from: Math.max(x.from - start, 0) / (60 * MIN), to: Math.min(x.to - start, DAY) / (60 * MIN),
  }));
}

export interface SessionState { session: Session; active: boolean; until: number; } // until:距收盘或下次开盘的毫秒数
export function sessionState(s: Session, at: number): SessionState {
  const spans = sessionSpans(s, at, at + 4 * DAY);
  const cur = spans.find((x) => x.from <= at);
  return cur ? { session: s, active: true, until: cur.to - at } : { session: s, active: false, until: spans[0].from - at };
}

export interface KeyTime { id: string; label: string; tz: string; at: number; group: "cny" | "global"; lateNight?: boolean; }
/** 关键时点(当地分钟数)。lateNight:属于前一交易日的凌晨,发生在周二至周六 */
export const KEY_TIMES: KeyTime[] = [
  { id: "pboc-fix", label: "人民币中间价", tz: "Asia/Shanghai", at: 9 * 60 + 15, group: "cny" },
  { id: "cny-open", label: "在岸开盘", tz: "Asia/Shanghai", at: 9 * 60 + 30, group: "cny" },
  { id: "cny-close", label: "在岸官方收盘价", tz: "Asia/Shanghai", at: 16 * 60 + 30, group: "cny" },
  { id: "cny-night", label: "在岸夜盘收盘", tz: "Asia/Shanghai", at: 3 * 60, group: "cny", lateNight: true },
  { id: "tokyo-fix", label: "东京定盘", tz: "Asia/Tokyo", at: 9 * 60 + 55, group: "global" },
  { id: "tokyo-cut", label: "东京期权到期", tz: "Asia/Tokyo", at: 15 * 60, group: "global" },
  { id: "ecb-fix", label: "ECB 参考价采集", tz: "Europe/Berlin", at: 14 * 60 + 15, group: "global" },
  { id: "us-data", label: "美国数据常见时点", tz: "America/New_York", at: 8 * 60 + 30, group: "global" },
  { id: "ny-cut", label: "纽约期权到期", tz: "America/New_York", at: 10 * 60, group: "global" },
  { id: "ldn-fix", label: "伦敦 4 点定盘", tz: "Europe/London", at: 16 * 60, group: "global" },
  { id: "ny-close", label: "纽约收盘 · 换日", tz: "America/New_York", at: 17 * 60, group: "global" },
];

/** 从 at 起该时点的下一次发生时刻(严格晚于 at) */
export function nextOccurrence(k: KeyTime, at: number): number {
  for (let d = dayOf(at) - DAY; ; d += DAY) {
    const w = weekday(d);
    if (k.lateNight ? w < 2 : w % 6 === 0) continue;
    const t = zonedTime(k.tz, d, k.at);
    if (t > at) return t;
  }
}

/** 某北京日内发生的全部时点(北京小时数),按时间先后排列 */
export function keyTimesOn(bjDay: number): { key: KeyTime; hour: number }[] {
  const start = bjDay - BJ;
  return KEY_TIMES
    .map((key) => ({ key, t: nextOccurrence(key, start - 1) }))
    .filter((x) => x.t < start + DAY)
    .map((x) => ({ key: x.key, hour: (x.t - start) / (60 * MIN) }))
    .sort((a, b) => a.hour - b.hour);
}
