/** 时钟引擎:用已公布的夏令时切换日核对,而不是和自己的常数比 */
import { describe, it, expect } from "vitest";
import { SESSIONS, KEY_TIMES, sessionBands, sessionState, sessionSpans, nextOccurrence, keyTimesOn, zonedTime, beijingDay, beijingHour } from "./clock";

const bj = (y: number, m: number, d: number, h = 0, mi = 0) => Date.UTC(y, m - 1, d, h - 8, mi);
const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);
const S = (id: string) => SESSIONS.find((s) => s.id === id)!;
const K = (id: string) => KEY_TIMES.find((k) => k.id === id)!;
const hourOn = (id: string, d: number) => keyTimesOn(d).find((x) => x.key.id === id)?.hour;

describe("夏令时", () => {
  it("伦敦开盘:冬令时北京 16 点、夏令时 15 点;悉尼方向相反", () => {
    expect(sessionBands(S("LDN"), day(2026, 1, 14))).toEqual([{ from: 0, to: 1 }, { from: 16, to: 24 }]);
    expect(sessionBands(S("LDN"), day(2026, 7, 15))).toEqual([{ from: 15, to: 24 }]);
    expect(sessionBands(S("NYC"), day(2026, 1, 14))).toEqual([{ from: 0, to: 6 }, { from: 21, to: 24 }]);
    expect(sessionBands(S("NYC"), day(2026, 7, 15))).toEqual([{ from: 0, to: 5 }, { from: 20, to: 24 }]);
    expect(sessionBands(S("SYD"), day(2026, 1, 14))).toEqual([{ from: 4, to: 13 }]);
    expect(sessionBands(S("SYD"), day(2026, 7, 15))).toEqual([{ from: 5, to: 14 }]);
  });
  it("欧美切换不同步的三周:2026 年美国 3/8 切、英国 3/29 切", () => {
    expect(hourOn("ny-cut", day(2026, 3, 6))).toBe(23);
    expect(hourOn("ny-cut", day(2026, 3, 9))).toBe(22);       // 美国已切
    expect(sessionBands(S("LDN"), day(2026, 3, 18))).toEqual([{ from: 0, to: 1 }, { from: 16, to: 24 }]); // 英国未切
    expect(sessionBands(S("NYC"), day(2026, 3, 18))).toEqual([{ from: 0, to: 5 }, { from: 20, to: 24 }]); // 纽约已是夏令时
    expect(sessionBands(S("LDN"), day(2026, 3, 31))).toEqual([{ from: 15, to: 24 }]);
  });
  it("切换当天的挂钟换算:纽约 2026-03-08 切换前后各一次、2026-11-01 切回", () => {
    expect(zonedTime("America/New_York", day(2026, 3, 8), 60)).toBe(Date.UTC(2026, 2, 8, 6));      // 01:00 EST
    expect(zonedTime("America/New_York", day(2026, 3, 8), 10 * 60)).toBe(Date.UTC(2026, 2, 8, 14)); // 10:00 EDT
    expect(zonedTime("America/New_York", day(2026, 11, 1), 10 * 60)).toBe(Date.UTC(2026, 10, 1, 15)); // 10:00 EST
  });
  it("上海、东京的时点全年不动", () => {
    for (const m of [1, 4, 7, 10]) {
      const d = day(2026, m, 14);
      expect(hourOn("pboc-fix", d)).toBe(9.25);
      expect(hourOn("tokyo-fix", d)).toBeCloseTo(8 + 55 / 60, 12);
    }
  });
  it("任意季节每个时段长度不变(9 小时)", () => {
    for (const s of SESSIONS) for (let m = 1; m <= 12; m++) {
      for (const x of sessionSpans(s, bj(2026, m, 10), bj(2026, m, 14))) expect(x.to - x.from).toBe(9 * 3_600_000);
    }
  });
});

describe("周末与倒计时", () => {
  it("北京周六:只剩伦敦、纽约周五的尾巴;北京周日:全天无时段", () => {
    const sat = day(2026, 12, 26), sun = day(2026, 12, 27);
    expect(sessionBands(S("NYC"), sat)).toEqual([{ from: 0, to: 6 }]);
    expect(sessionBands(S("LDN"), sat)).toEqual([{ from: 0, to: 1 }]);
    for (const id of ["SYD", "TYO"]) expect(sessionBands(S(id), sat)).toEqual([]);
    for (const s of SESSIONS) expect(sessionBands(s, sun)).toEqual([]);
  });
  it("状态与时段一致:周日中午全部休市,下一个开盘的是悉尼", () => {
    const at = bj(2026, 12, 27, 12), st = SESSIONS.map((s) => sessionState(s, at));
    expect(st.every((x) => !x.active)).toBe(true);
    expect(st.reduce((a, b) => (b.until < a.until ? b : a)).session.id).toBe("SYD");
    expect(sessionState(S("LDN"), bj(2026, 12, 28, 16, 30))).toMatchObject({ active: true, until: 8.5 * 3_600_000 });
  });
  it("中间价倒计时跳过周末;夜盘收盘在周二至周六凌晨", () => {
    expect(nextOccurrence(K("pboc-fix"), bj(2026, 12, 25, 10))).toBe(bj(2026, 12, 28, 9, 15));
    expect(nextOccurrence(K("cny-night"), bj(2026, 12, 25, 10))).toBe(bj(2026, 12, 26, 3));  // 周六凌晨
    expect(nextOccurrence(K("cny-night"), bj(2026, 12, 26, 4))).toBe(bj(2026, 12, 29, 3));   // 周二凌晨
  });
  it("严格晚于当前时刻,且最多等 4 天", () => {
    for (let i = 0; i < 24 * 14; i++) {
      const at = bj(2026, 3, 1) + i * 3_600_000;
      for (const k of KEY_TIMES) { const dt = nextOccurrence(k, at) - at; expect(dt).toBeGreaterThan(0); expect(dt).toBeLessThan(4 * 86_400_000); }
    }
  });
  it("北京日与小时数", () => {
    const at = bj(2026, 12, 25, 23, 30);
    expect(beijingDay(at)).toBe(day(2026, 12, 25));
    expect(beijingHour(at)).toBe(23.5);
  });
});
