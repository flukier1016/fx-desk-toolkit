/** 期限点的取数规则:期限结构页和风险阶梯页共用 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { pairCal } from "../lib/calendar";
import { addDays, diffDays, parseIso } from "../lib/dates";
import { buildVolCurve } from "../lib/volterm";
import { save } from "./store";
import { eventMap, KEY, loadVolTerm, pillars, quoted, validEvents, type Saved } from "./volterm";

const cal = pairCal("USD", "CNY"), asof = parseIso("2026-12-25"), blank: Saved = { vols: {}, weekend: 0.3, events: [{ iso: "2027-01-28", weight: 3 }] };
const curveOf = (st: Saved, m: { pair: string; sigma: number; T: number }, day = asof) => buildVolCurve(day, pillars(st, m, day, cal), st.weekend, eventMap(validEvents(st)))!;

describe("期限点", () => {
  it("示例曲线穿过顶部的 σ;把曲线上任一点写回顶部,曲线不变", () => {
    let m = { pair: "USDCNY", sigma: 0.055, T: 0.25 }; const first = curveOf(blank, m);
    expect(first.vol(addDays(asof, 91))).toBeCloseTo(0.055, 12);
    for (const d of [14, 200, 45, 14, 400]) { m = { ...m, sigma: curveOf(blank, m).vol(addDays(asof, d)), T: d / 365 }; for (const x of [7, 45, 91, 300, 400]) expect(curveOf(blank, m).vol(addDays(asof, x))).toBeCloseTo(first.vol(addDays(asof, x)), 12); }
  });
  it("填过报价就只用填过的点:1M 7%、3M 7.2%,45 天按总方差插值(手算)", () => {
    const st: Saved = { vols: { USDCNY: { "1M": 7, "3M": 7.2 } }, weekend: 1, events: [] }, day = parseIso("2027-01-12"), ns = pillars(st, { pair: "USDCNY", sigma: 0.055, T: 0.25 }, day, cal);
    expect(ns.map((n) => n.label)).toEqual(["1M", "3M"]);
    const [a, b] = ns.map((n) => diffDays(day, n.day)), W = 0.07 ** 2 * a + (0.072 ** 2 * b - 0.07 ** 2 * a) * ((45 - a) / (b - a));
    expect(buildVolCurve(day, ns)!.vol(addDays(day, 45))).toBeCloseTo(Math.sqrt(W / 45), 12);
  });
  it("零和负数不算报价;别的货币对填的不串过来", () => expect(pillars({ vols: { USDCNY: { "1M": -5, "3M": 0 }, EURUSD: { "1M": 9 } }, weekend: 1, events: [] }, { pair: "USDCNY", sigma: 0.055, T: 0.25 }, asof, cal)).toHaveLength(8));
  it("给头寸估值时不用示例形状:没填报价各点都取顶部的 σ,填过就用报价", () => {
    const m = { pair: "USDCNY", sigma: 0.055, T: 0.25 }, own: Saved = { ...blank, vols: { USDCNY: { "1Y": 6.5 }, EURUSD: { "1M": 9 } } };
    expect(pillars(blank, m, asof, cal, true).map((n) => n.vol)).toEqual(Array(8).fill(0.055)); expect(new Set(pillars(blank, m, asof, cal).map((n) => n.vol)).size).toBe(8);
    expect(pillars(own, m, asof, cal, true).map((n) => [n.label, n.vol])).toEqual([["1Y", 0.065]]);
    expect([quoted(blank, "USDCNY"), quoted(own, "USDCNY"), quoted(own, "USDJPY"), quoted({ ...blank, vols: { USDCNY: { "1M": 0, "3M": -5 } } }, "USDCNY")]).toEqual([false, true, false, false]);
  });
  it("春节、中秋前后 1W 与 2W 同一天到期:只留一个,曲线照样建得出来", () => {
    for (const d of ["2027-01-27", "2027-01-28", "2027-01-29", "2027-09-22"]) { const ns = pillars(blank, { pair: "USDCNY", sigma: 0.055, T: 0.25 }, parseIso(d), cal); expect(ns, d).toHaveLength(7); expect(curveOf(blank, { pair: "USDCNY", sigma: 0.055, T: 0.25 }, parseIso(d)), d).not.toBeNull(); }
  });
  it("周末或读不懂的日期没有期限点", () => expect([parseIso("2026-12-26"), NaN].map((d) => pillars(blank, { pair: "USDCNY", sigma: 0.055, T: 0.25 }, d, cal))).toEqual([[], []]));
});
describe("存档", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("报价、周末权重、事件都原样读回来;坏的数字丢掉,没存过用默认值", () => {
    const mem = new Map<string, string>(); vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
    expect(loadVolTerm()).toEqual({ vols: {}, weekend: 0.3, events: [] });
    const st: Saved = { vols: { USDCNY: { "1M": 7, "3M": 7.2 }, EURUSD: { "1Y": 8 } }, weekend: 0.1, events: [{ iso: "2027-01-28", weight: 3 }] };
    save(KEY, st); expect(loadVolTerm()).toEqual(st);
    save(KEY, { ...st, vols: { USDCNY: { "1M": NaN, "3M": 7.2 }, EURUSD: 3 }, weekend: 0 }); expect(loadVolTerm()).toEqual({ ...st, vols: { USDCNY: { "3M": 7.2 } }, weekend: 0 });
  });
  it("事件的权重清空后刷新,那一行还在,只是不计入", () => {
    const mem = new Map<string, string>(); vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
    save(KEY, { ...blank, events: [{ iso: "2027-01-28", weight: NaN }, { iso: "", weight: 2 }, { iso: "2027-01-29", weight: 2 }] });
    const st = loadVolTerm(); expect(st.events).toEqual([{ iso: "2027-01-28", weight: NaN }, { iso: "", weight: 2 }, { iso: "2027-01-29", weight: 2 }]); expect(validEvents(st)).toEqual([{ iso: "2027-01-29", weight: 2 }]);
  });
});
