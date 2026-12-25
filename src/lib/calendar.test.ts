import { describe, it, expect } from "vitest";
import { addDays, addMonths, isWeekend, parseIso, toIso } from "./dates";
import { FWD_TENORS, inCoverage, interpPoints, isGood, isHoliday, nextGood, optionDates, pairCal, spotDate, tenorDate, type PointNode } from "./calendar";
import { PAIRS } from "./conventions";
import { HOLIDAYS, HOLIDAY_END, HOLIDAY_START } from "./holidays";

const cal = (p: string) => pairCal(p.slice(0, 3), p.slice(3));
const spot = (p: string, d: string) => toIso(spotDate(parseIso(d), cal(p)));
const T = (label: string) => FWD_TENORS.find((t) => t.label === label)!;
const fwd = (p: string, s: string, t: string) => toIso(tenorDate(parseIso(s), T(t), cal(p)));
const opt = (p: string, d: string, t: string) => { const x = optionDates(parseIso(d), T(t), cal(p)); return [toIso(x.expiry), toIso(x.delivery)]; };

describe("即期日(手工数出来的例子)", () => {
  it.each([
    ["EURUSD", "2026-12-23", "2026-12-28", "T+2 是圣诞节,两边都休,顺延到周一"],
    ["EURUSD", "2026-12-24", "2026-12-29", "T+1 是欧元假日,不计数"],
    ["USDCNY", "2026-12-24", "2026-12-28", "T+1 只有美元休,照样计数"],
    ["USDCNY", "2027-01-14", "2027-01-19", "T+2 是美元假日,不能交割"],
    ["USDCNY", "2027-01-15", "2027-01-19", "与前一天落在同一个即期日"],
    ["USDCNY", "2027-02-03", "2027-02-16", "春节 5 日到 12 日,15 日又是美国总统日"],
    ["USDJPY", "2026-12-30", "2027-01-05", "日本 12 月 31 日到 1 月 3 日休"],
    ["USDCAD", "2026-12-24", "2026-12-29", "T+1 货币对:圣诞节和节礼日补休都跳过"],
    ["EURJPY", "2027-01-14", "2027-01-19", "交叉盘也不在美元假日交割"],
    ["USDCNH", "2027-02-04", "2027-02-10", "离岸按香港假日,只休 8 日和 9 日"],
  ])("%s %s → %s(%s)", (p, d, want) => expect(spot(p, d)).toBe(want));
});

it("即期日与 Clark(2011)1.4 节的两步算法逐日一致:45 个货币对,含交叉盘和 USDCAD", () => {
  const off = Object.fromEntries(Object.entries(HOLIDAYS).map(([k, v]) => [k, new Set(v.split(" "))]));
  // 往后走到下一个工作日,跳过列出的各币种的假日
  const next = (iso: string, skip: string[]) => {
    const d = new Date(`${iso}T00:00:00Z`);
    do d.setUTCDate(d.getUTCDate() + 1); while ([0, 6].includes(d.getUTCDay()) || skip.some((c) => off[c].has(d.toISOString().slice(0, 10))));
    return d.toISOString().slice(0, 10);
  };
  const bad: string[] = [], ccys = Object.keys(HOLIDAYS);
  let n = 0;
  for (const x of ccys) for (const y of ccys) {
    if (x >= y) continue;
    const [b, q] = y === "USD" && !["AUD", "EUR", "GBP"].includes(x) ? [y, x] : [x, y]; // USDCAD 是 T+1,要按市场的写法排
    for (let d = HOLIDAY_START; d <= HOLIDAY_END; d = toIso(addDays(parseIso(d), 1))) {
      const mid = b + q === "USDCAD" ? d : next(d, [b, q].filter((c) => c !== "USD")), want = next(mid, [b, q, "USD"]);
      if (spot(b + q, d) !== want) bad.push(`${b}${q} ${d}: ${spot(b + q, d)} ≠ ${want}`);
      n++;
    }
  }
  expect(bad).toEqual([]);
  expect(n).toBe(45 * 372);
});

describe("期限日与期权日", () => {
  it("修正顺延:5 月 29 日是周六、31 日美国休市,退回 28 日而不跨到 6 月", () => expect(fwd("EURUSD", "2027-04-29", "1M")).toBe("2027-05-28"));
  it("月末对月末:即期是 1 月最后营业日,1M 落在 2 月最后营业日", () => expect(fwd("EURUSD", "2027-01-29", "1M")).toBe("2027-02-26"));
  it("1 个月以内只顺延", () => expect(fwd("USDCNY", "2027-01-29", "1W")).toBe("2027-02-16"));
  it("按月:先定交割日再倒推到期日", () => expect(opt("EURUSD", "2026-12-23", "1M")).toEqual(["2027-01-26", "2027-01-28"]));
  it("按周:离岸从交易日数 7 天,境内从交割日倒推两个营业日", () => {
    expect(opt("EURUSD", "2026-12-23", "1W")).toEqual(["2026-12-30", "2027-01-04"]);
    expect(opt("USDCNY", "2026-12-24", "1W")).toEqual(["2026-12-30", "2027-01-04"]);
  });
  it("元旦不能到期:按周顺延,按月往前;境内还要避开人民币假日,离岸不用", () => {
    expect(opt("EURUSD", "2026-12-25", "1W")).toEqual(["2027-01-04", "2027-01-06"]);
    expect(opt("USDCNY", "2026-12-25", "1W")).toEqual(["2026-12-31", "2027-01-05"]);
    expect(opt("USDCNH", "2027-02-01", "1W")).toEqual(["2027-02-08", "2027-02-11"]); // 香港假日当天照样到期
    expect(opt("USDCNY", "2027-02-01", "1W")).toEqual(["2027-02-04", "2027-02-16"]); // 从 16 日往前数第二个人民币营业日:15 日、春节前的 4 日
  });
  it("没有假日表的货币对,唯一对得上的到期日是元旦时退到前一个工作日,不死循环", () => {
    const x = optionDates(parseIso("2026-11-27"), T("1M"), { ccys: ["USD"], lag: 2, onshore: false });
    expect([toIso(x.expiry), toIso(x.delivery)]).toEqual(["2026-12-31", "2027-01-04"]);
    const y = optionDates(parseIso("2026-12-01"), T("1M"), { ccys: [], lag: 2, onshore: false });
    expect([toIso(y.expiry), toIso(y.delivery)]).toEqual(["2026-12-31", "2027-01-04"]);
    const z = optionDates(parseIso("2026-11-03"), T("2M"), { ccys: [], lag: 2, onshore: false });
    expect([toIso(z.expiry), toIso(z.delivery)]).toEqual(["2026-12-31", "2027-01-05"]);
  });
});

describe("全年逐日的不变量(8 个货币对)", () => {
  const days: number[] = [];
  for (let d = parseIso("2026-12-28"); d <= parseIso("2027-11-30"); d = addDays(d, 1)) if (!isWeekend(d)) days.push(d);
  it.each([...PAIRS.map((p) => p.symbol), "USDCAD", "EURJPY"])("%s", (p) => {
    const c = p === "CUSTOM" ? pairCal("FOR", "DOM") : cal(p);
    let prev = 0;
    for (const d of days) {
      const s = spotDate(d, c), w = `${p} ${toIso(d)}`;
      expect(isGood(s, c) && s > d && s >= prev, w).toBe(true);
      prev = s;
      // 即期与交易日之间恰好隔 lag−1 个“非美元一侧开门”的工作日
      let between = 0;
      for (let x = addDays(d, 1); x < s; x = addDays(x, 1)) if (!isWeekend(x) && !c.ccys.some((k) => k !== "USD" && isHoliday(k, x))) between++;
      expect(between, w).toBeGreaterThanOrEqual(c.lag - 1);
      let last = nextGood(s, c);
      for (const t of FWD_TENORS) {
        const f = tenorDate(s, t, c), o = optionDates(d, t, c);
        expect(isGood(f, c) && f >= last, `${w} ${t.label}`).toBe(true);
        last = f;
        if (t.unit === "M") expect(toIso(f).slice(0, 7), `${w} ${t.label}`).toBe(toIso(addMonths(s, t.n)).slice(0, 7));
        expect(!isWeekend(o.expiry) && !toIso(o.expiry).endsWith("-01-01") && !(c.onshore && isHoliday("CNY", o.expiry)) && o.expiry >= d, `${w} ${t.label} 期权到期日`).toBe(true);
        expect(spotDate(o.expiry, c) <= o.delivery && spotDate(addDays(o.expiry, 1), c) >= o.delivery, `${w} ${t.label} 期权交割日`).toBe(true);
        if (t.unit === "M") expect(o.delivery).toBe(f);
      }
    }
  });
  it("坏日期不会死循环", () => {
    expect(optionDates(NaN, T("1M"), cal("EURUSD")).expiry).toBeNaN();
    expect(tenorDate(NaN, T("1M"), cal("EURUSD"))).toBeNaN();
    expect(spotDate(NaN, cal("EURUSD"))).toBeNaN();
    expect(inCoverage(parseIso("2028-01-03"))).toBe(false);
  });
});

describe("零散日期插值", () => {
  const n = (label: string, d: string, pts: number): PointNode => ({ label, day: parseIso(d), pts });
  const nodes = [n("3M", "2027-03-29", -430), n("SPOT", "2026-12-28", 0), n("1M", "2027-01-28", -140)];
  it("节点处取原值,中间按天数线性,超出范围不外推", () => {
    expect(interpPoints(nodes, parseIso("2027-01-28"))!.pts).toBe(-140);
    expect(interpPoints(nodes, parseIso("2026-12-28"))!.pts).toBe(0);
    const mid = interpPoints(nodes, parseIso("2027-02-27"))!; // 1M 后 30 天,1M 到 3M 共 60 天
    expect(mid.pts).toBeCloseTo(-285, 10);
    expect([mid.lo.label, mid.hi.label]).toEqual(["1M", "3M"]);
    expect(interpPoints(nodes, parseIso("2026-12-24"))).toBeNull();
    expect(interpPoints(nodes, parseIso("2027-04-01"))).toBeNull();
  });
  it("有一档没填:跳过它,用两边的节点插值;要的正好是这一天也一样", () => {
    const gap = [...nodes, n("2M", "2027-02-27", NaN)], x = interpPoints(gap, parseIso("2027-02-27"))!;
    expect(x.pts).toBeCloseTo(-285, 10); expect([x.lo.label, x.hi.label]).toEqual(["1M", "3M"]);
  });
});
