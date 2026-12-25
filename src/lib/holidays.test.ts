import { describe, it, expect } from "vitest";
import { HOLIDAYS } from "./holidays";
import { addDays, isWeekend, parseIso, toIso, weekday } from "./dates";

/** 按各国放假规则和农历另推一遍 2027 年,与假日表逐日比对:少一天或多一天都过不了 */
const Y = 2027, d = (m: number, day: number) => parseIso(`${Y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
/** 某月第 n 个星期 w;n 为 −1 表示最后一个 */
const nth = (m: number, w: number, n: number) => {
  if (n > 0) return addDays(d(m, 1), ((w - weekday(d(m, 1)) + 7) % 7) + 7 * (n - 1));
  let x = addDays(m === 12 ? parseIso(`${Y + 1}-01-01`) : d(m + 1, 1), -1); while (weekday(x) !== w) x = addDays(x, -1); return x;
};
/** 复活节星期日(公历,Butcher 算法) */
const easter = (() => {
  const a = Y % 19, b = Math.floor(Y / 100), c = Y % 100, k = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - k - g + 15) % 30, i = Math.floor(c / 4), j = c % 4, l = (32 + 2 * e + 2 * i - h - j) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return d(Math.floor(n / 31), (n % 31) + 1);
})();
const lunarFmt = new Intl.DateTimeFormat("en-u-ca-chinese", { month: "numeric", day: "numeric", timeZone: "UTC" });
/** 农历某月某日对应的公历日(不取闰月) */
const lunar = (m: number, day: number) => { for (let x = d(1, 25); ; x = addDays(x, 1)) { const p = lunarFmt.formatToParts(x), v = (t: string) => p.find((q) => q.type === t)?.value; if (v("month") === String(m) && v("day") === String(day)) return x; } };
const nextWorkday = (x: number, taken: number[] = []) => { while (isWeekend(x) || taken.includes(x)) x = addDays(x, 1); return x; };
const run = (from: number, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i));

const goodFriday = addDays(easter, -2), easterMonday = addDays(easter, 1), newYear = d(1, 1);
const xmas = nextWorkday(d(12, 25)), boxing = nextWorkday(d(12, 26), [xmas]); // 落在周末就补到下一个工作日
const cny = d(2, 6); // 国务院办公厅通知里的年初一;这一年的朔离午夜很近,ICU 的近似算法会算成 7 日,所以不用 lunar(1, 1)

const RULES: Record<string, number[]> = {
  // 落在周日的补周一,落在周六的不补(联储规则)
  USD: [newYear, nth(1, 1, 3), nth(2, 1, 3), nth(5, 1, -1), d(6, 19), addDays(d(7, 4), weekday(d(7, 4)) === 0 ? 1 : 0), nth(9, 1, 1), nth(10, 1, 2), d(11, 11), nth(11, 4, 4), d(12, 25)],
  EUR: [newYear, goodFriday, easterMonday, d(5, 1), d(12, 25), d(12, 26)],
  GBP: [newYear, goodFriday, easterMonday, nth(5, 1, 1), nth(5, 1, -1), nth(8, 1, -1), xmas, boxing],
  CHF: [newYear, d(1, 2), goodFriday, easterMonday, d(5, 1), addDays(easter, 39), addDays(easter, 50), d(8, 1), d(12, 25), d(12, 26)],
  // 维多利亚日是 5 月 25 日之前最近的周一
  CAD: [newYear, nth(2, 1, 3), goodFriday, run(d(5, 18), 7).find((x) => weekday(x) === 1)!, d(7, 1), nth(8, 1, 1), nth(9, 1, 1), d(9, 30), nth(10, 1, 2), d(11, 11), xmas, boxing],
  AUD: [newYear, d(1, 26), goodFriday, easterMonday, nextWorkday(d(4, 25)), nth(6, 1, 2), nth(8, 1, 1), nth(10, 1, 1), xmas, boxing],
  // 春分、秋分按日本国立天文台公布的 3 月 21 日、9 月 23 日;落在周日的补周一
  JPY: [newYear, d(1, 2), d(1, 3), nth(1, 1, 2), d(2, 11), d(2, 23), nextWorkday(d(3, 21)), d(4, 29), d(5, 3), d(5, 4), d(5, 5), nth(7, 1, 3), d(8, 11), nth(9, 1, 3), d(9, 23), nth(10, 1, 2), d(11, 3), d(11, 23), d(12, 31)],
  // 年初一、二、三里有一天是周日就补年初四;圣诞次日落在周日,补下一个工作日
  HKD: [newYear, ...run(cny, 4), goodFriday, addDays(easter, -1), easterMonday, d(4, 5), d(5, 1), lunar(4, 8), lunar(5, 5), d(7, 1), addDays(lunar(8, 15), 1), d(10, 1), lunar(9, 9), nextWorkday(d(12, 26))],
  // 除夕起连放到初七;五一放 5 天、国庆放 7 天(国务院办公厅 2026-11 通知)
  CNY: [newYear, ...run(addDays(cny, -1), 8), d(4, 5), ...run(d(5, 1), 5), lunar(5, 5), lunar(8, 15), ...run(d(10, 1), 7)],
};

describe("假日表与放假规则逐日一致(2027 年)", () => {
  it("农历与复活节算得对", () => expect([lunar(5, 5), lunar(8, 15), easter].map(toIso)).toEqual(["2027-06-09", "2027-09-15", "2027-03-28"]));
  it.each(Object.keys(RULES))("%s", (ccy) => {
    const want = [...new Set(RULES[ccy])].filter((x) => !isWeekend(x)).sort((a, b) => a - b).map(toIso);
    expect(HOLIDAYS[ccy].split(" ").filter((x) => x.startsWith(`${Y}-`))).toEqual(want);
  });
  it("新加坡:农历年、耶稣受难日、卫塞节、国庆能推的都在;回历和屠妖节按公布的日子", () => {
    const got = HOLIDAYS.SGD.split(" ").filter((x) => x.startsWith(`${Y}-`));
    expect(got).toEqual([...[newYear, addDays(cny, 2), goodFriday, lunar(4, 15), d(8, 9)].map(toIso), "2027-03-10", "2027-05-17", "2027-10-28"].sort());
  });
  it("每张表按日期排好、不重复、没有周末", () => {
    for (const [ccy, s] of Object.entries(HOLIDAYS)) { const xs = s.split(" "); expect(xs, ccy).toEqual([...new Set(xs)].sort()); expect(xs.filter((x) => isWeekend(parseIso(x))), ccy).toEqual([]); }
  });
});
