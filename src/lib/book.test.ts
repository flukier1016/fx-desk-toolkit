import { describe, it, expect } from "vitest";
import { addMonths, diffDays, isWeekend, parseIso, toIso, today, weekday } from "./dates";
import { bucketRisk, guessPair, parseBook, totalRisk, valueBook, ZERO, type Position } from "./book";
import { barrierGreeks } from "./barrier";
import { contToSimple, fxBasis, forwardRate, simpleToCont } from "./cip";
import { gk, gkPrice, vanna, volga } from "./gk";
import { pnlAttribution } from "./pnl";
import { defaultMarket } from "./marketState";

const near = (a: number, b: number, tol: number, msg = "") => expect(Math.abs(a - b), `${msg} ${a} vs ${b}`).toBeLessThanOrEqual(tol);
const day = (s: string) => parseIso(s);

describe("日历日运算", () => {
  it("ISO 往返;不存在的日期和错误格式返回 NaN", () => {
    for (const s of ["2026-12-25", "2024-02-29", "2027-01-01"]) expect(toIso(day(s))).toBe(s);
    for (const s of ["2026-02-30", "2025-02-29", "2026-13-01", "26-1-1", ""]) expect(day(s)).toBeNaN();
    expect(toIso(NaN)).toBe(""); expect(toIso(Infinity)).toBe(""); expect(toIso(9e15)).toBe(""); // Date 装不下的日子不抛异常,否则整页打不开
  });
  it("加月:目标月没有这一天取月末,跨年和负数都对", () => {
    const add = (s: string, n: number) => toIso(addMonths(day(s), n));
    expect(add("2026-01-31", 1)).toBe("2026-02-28"); expect(add("2024-01-31", 1)).toBe("2024-02-29");
    expect(add("2026-11-30", 3)).toBe("2027-02-28"); expect(add("2026-03-31", -1)).toBe("2026-02-28"); expect(add("2026-01-15", -13)).toBe("2024-12-15");
  });
  it("星期与天数差;跨夏令时切换日仍是整天", () => {
    expect(weekday(day("2026-12-25"))).toBe(5); expect(isWeekend(day("2026-12-26"))).toBe(true); expect(isWeekend(day("2026-12-28"))).toBe(false);
    expect(diffDays(day("2026-03-07"), day("2026-03-09"))).toBe(2); expect(diffDays(day("2026-12-25"), day("2027-12-25"))).toBe(365);
    expect(toIso(today(new Date(2026, 11, 25, 23, 59)))).toBe("2026-12-25");
  });
});

describe("头寸簿估值", () => {
  const m = defaultMarket("USDCNY"), now = day("2026-12-25");
  const pos = (over: Partial<Position> = {}): Position => ({ id: "a", ts: 0, pair: "USDCNY", side: "buy", cp: "call", K: 7.25, sigma: 0.06, notional: 1e6, expiry: "2027-03-25", note: "", ...over });

  it("用这一笔自己的到期日,不是全局 T", () => {
    const [r] = valueBook([pos()], m, now);
    expect(r.days).toBe(90);
    near(r.risk!.pv, 1e6 * gkPrice("call", { ...m, K: 7.25, sigma: 0.06, T: 90 / 365 }), 1e-6);
    const [f] = valueBook([pos({ expiry: undefined })], m, now); near(f.days, m.T * 365, 1e-12);
  });
  it("别的货币对不估值、已到期的不计入,当天到期按内在值", () => {
    const rows = valueBook([pos({ pair: "USDJPY", K: 150 }), pos({ expiry: "2026-12-24" }), pos({ expiry: "2026-12-25", K: 7.0 })], m, now);
    expect(rows.map((r) => r.status)).toEqual(["other-pair", "expired", "live"]);
    near(rows[2].risk!.pv, 1e6 * (m.S - 7.0), 1e-6); near(rows[2].risk!.delta, 1e6, 1e-6); expect([rows[2].risk!.vega, rows[2].risk!.theta]).toEqual([0, 0]); // 没有“再过一天”
    near(totalRisk(rows).pv, 1e6 * (m.S - 7.0), 1e-6);
  });
  it("买一笔卖一笔同样的合约,全部归零;各桶之和等于合计", () => {
    const pair = valueBook([pos(), pos({ side: "sell" })], m, now);
    for (const k of Object.keys(ZERO) as (keyof typeof ZERO)[]) near(totalRisk(pair)[k], 0, 1e-9, k);
    const many = valueBook(["2026-12-28", "2027-01-20", "2027-03-25", "2027-06-20", "2027-12-20", "2028-12-20"].map((expiry, i) => pos({ expiry, side: i % 2 ? "sell" : "buy", K: 7 + i * 0.1 })), m, now);
    const b = bucketRisk(many);
    expect(b.map((x) => x.n)).toEqual([1, 1, 1, 1, 1, 1]);
    for (const k of Object.keys(ZERO) as (keyof typeof ZERO)[]) near(b.reduce((a, x) => a + x.risk[k], 0), totalRisk(many)[k], 1e-6, k);
  });
  it("gamma、vanna、vega 的量纲:和重估差分一致", () => {
    const one = (mk: typeof m) => valueBook([pos()], mk, now, "market")[0].risk!;
    const r = one(m), h = 1e-4;
    near((one({ ...m, S: m.S * (1 + h) }).delta - one({ ...m, S: m.S * (1 - h) }).delta) / (2 * h) * 0.01, r.gamma, Math.abs(r.gamma) * 1e-4);
    near((one({ ...m, sigma: m.sigma + h }).delta - one({ ...m, sigma: m.sigma - h }).delta) / (2 * h) * 0.01, r.vanna, Math.abs(r.gamma) * 1e-4);
    near((one({ ...m, sigma: m.sigma + h }).pv - one({ ...m, sigma: m.sigma - h }).pv) / (2 * h) * 0.01, r.vega, r.vega * 1e-5);
  });
  it("读档:旧版没有货币对的头寸按行权价归类,坏行丢弃", () => {
    expect(guessPair(7.3, m)).toBe("USDCNY"); expect(guessPair(150, m)).toBe("USDJPY"); expect(guessPair(1.1, m)).toBe("EURUSD");
    const { pair: _p, expiry: _e, ...old } = pos();
    const got = parseBook([old, { ...pos(), K: null }, null, 3, { ...pos(), cp: "x" }, { ...pos(), expiry: "2026-02-30" }, { ...pos(), expiry: "2026-12-20T00:00:00Z" }], m, 5);
    expect(got.map((p) => [p.pair, p.expiry])).toEqual([["USDCNY", undefined], ["USDCNY", "2026-02-30"], ["USDCNY", "2026-12-20"]]);
    expect(valueBook(got, m, now).map((r) => r.status)).toEqual(["live", "bad", "expired"]); // 读不懂的到期日不估值,不能当成“跟随 T”悄悄算进合计
    expect(parseBook({}, m, 5)).toEqual([]);
  });
});

describe("掉期点:计息基准与基差符号", () => {
  it("货币市场单利与连续复利往返;两种报法算出同一个远期", () => {
    for (const r of [-0.005, 0.019, 0.08]) for (const d of [1, 30, 91, 365]) for (const b of ["ACT/360", "ACT/365"] as const)
      near(contToSimple(simpleToCont(r, d, b), d, b), r, 1e-14);
    // USD 5% ACT/360、GBP 4% ACT/365,91 天
    const F = 1.27 * (1 + 0.05 * 91 / 360) / (1 + 0.04 * 91 / 365);
    near(forwardRate(1.27, simpleToCont(0.05, 91, "ACT/360"), simpleToCont(0.04, 91, "ACT/365"), 91 / 365, "continuous"), F, 1e-14);
  });
  it("基差报在非美元一侧:掉期借美元变贵时,USDJPY 和 EURUSD 都显示为负", () => {
    const T = 0.25, b = -0.002;
    // USDJPY:隐含日元利率 = 日元利率 + b;EURUSD:隐含欧元利率 = 欧元利率 + b
    const jpy = fxBasis(155, 155 * Math.exp((0.005 + b - 0.043) * T), 0.005, 0.043, T, "JPY");
    const eur = fxBasis(1.08, 1.08 * Math.exp((0.043 - (0.021 + b)) * T), 0.043, 0.021, T, "USD");
    expect(jpy.leg).toBe("dom"); expect(eur.leg).toBe("for");
    near(jpy.value, b, 1e-13); near(eur.value, b, 1e-13);
  });
});

describe("归因与障碍希腊字母", () => {
  it("补上 vanna、volga 后残差明显变小", () => {
    const before = { S: 7.2, K: 7.4, rd: 0.019, rf: 0.043, sigma: 0.055, T: 0.25 }, dS = 0.05, dSigma = 0.01;
    const after = { ...before, S: before.S + dS, sigma: before.sigma + dSigma };
    const g = gk("call", before), base = { delta: g.deltaSpot, gamma: g.gamma, vega: g.vega, thetaDay: g.thetaDay, dS, dSigma, days: 0, notional: 1e6 };
    const plain = pnlAttribution(base, { cp: "call", before, after });
    const full = pnlAttribution({ ...base, vanna: vanna(before), volga: volga(before) }, { cp: "call", before, after });
    expect(Math.abs(full.residual!)).toBeLessThan(Math.abs(plain.residual!) / 5);
    near(full.vanna + full.volga + plain.explained, full.explained, 1e-6);
  });
  it("敲入 + 敲出的希腊字母 = 香草;障碍很远时敲出 = 香草", () => {
    const c = { S: 7.2, K: 7.2, B: 7.05, rd: 0.019, rf: 0.043, sigma: 0.055, T: 0.25 }, g = gk("call", c);
    const ki = barrierGreeks("call", "down", "in", c), ko = barrierGreeks("call", "down", "out", c);
    // 中心差分的截断误差 h²/6·∂³V/∂S³ ≈ 1.5e-7(h = S/10000)
    near(ki.delta + ko.delta, g.deltaSpot, 5e-7); near(ki.gamma + ko.gamma, g.gamma, 1e-4); near(ki.vegaPct + ko.vegaPct, g.vegaPct, 1e-8);
    const far = barrierGreeks("call", "down", "out", { ...c, B: 5 });
    near(far.delta, g.deltaSpot, 5e-7); near(far.gamma, g.gamma, 1e-4); near(far.vegaPct, g.vegaPct, 1e-8);
  });
  it("贴着障碍也不越界取点:离障碍 0.001 时敲出 delta 仍等于解析极限附近的有限值", () => {
    const c = { S: 7.051, K: 7.2, B: 7.05, rd: 0.019, rf: 0.043, sigma: 0.055, T: 0.25 };
    const a = barrierGreeks("call", "down", "out", c), wide = (barrierGreeks("call", "down", "out", { ...c, S: 7.052 }).price - barrierGreeks("call", "down", "out", { ...c, S: 7.0505 }).price) / 0.0015;
    expect(a.price).toBeGreaterThan(0); near(a.delta, wide, Math.abs(wide) * 0.02);
  });
});
