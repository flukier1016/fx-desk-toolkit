/** 固定数值断言。审查时往引擎里植入 31 个错误(反号、漏乘、取错字段、忽略参数),原有测试放过了 26 个;
 *  这里逐项补上能拦住它们的数字。数值来自 SciPy 另算、手算或公开文献,不取自引擎本身。 */
import { describe, it, expect } from "vitest";
import { payoffStats, preset, priceStrategy, valueCurve, type Leg, type PresetId } from "./strategy";
import { ladder } from "./ladder";
import { totalRisk, valueBook, type Position } from "./book";
import { pchip, smileStrikes } from "./smile";
import { buildSmile, pairSmile } from "./surface";
import { impliedBasis, swapPoints } from "./cip";
import { pnlAttribution } from "./pnl";
import { defaultDelta, mmBasis, PAIRS, pairConv, TENORS } from "./conventions";
import { KEY_TIMES, nextOccurrence } from "./clock";
import { barrierGreeks, barrierPrice, bgkAdjustedBarrier } from "./barrier";
import { fwd, gk, gkPrice, strikeFromDelta } from "./gk";
import { defaultMarket } from "./marketState";
import { parseIso } from "./dates";
import fx from "./published.fixture.json";

const near = (a: number, b: number, tol: number, msg?: string) => expect(Math.abs(a - b), `${msg ?? ""} ${a} vs ${b}`).toBeLessThanOrEqual(tol);
const m = { S: 7.2, rd: 0.019, rf: 0.043, T: 0.25 };

describe("组合策略", () => {
  it.each<[PresetId, string[]]>([
    ["straddle", ["+call ATM", "+put ATM"]], ["strangle25", ["+call 25C", "+put 25P"]], ["rr25", ["+call 25C", "-put 25P"]],
    ["butterfly25", ["+call 25C", "+put 25P", "-call ATM", "-put ATM"]], ["seagull", ["+call ATM", "-call 25C", "-put 25P"]],
  ])("%s 的腿:买卖方向和行权价", (id, want) => {
    const Kc = strikeFromDelta("call", 0.25, 7.2, 0.019, 0.043, 0.055, 0.25, "spot"), Kp = strikeFromDelta("put", 0.25, 7.2, 0.019, 0.043, 0.055, 0.25, "spot");
    expect(preset(id, m, 0.055).map((l) => `${l.qty > 0 ? "+" : "-"}${l.cp} ${l.K === Kc ? "25C" : l.K === Kp ? "25P" : "ATM"}`)).toEqual(want);
  });
  const legs: Leg[] = [{ cp: "call", K: 7.2, qty: 1, sigma: 0.06 }, { cp: "put", K: 7.1, qty: -2, sigma: 0.065 }, { cp: "call", K: 7.4, qty: 0.5, sigma: 0.058 }];
  it("合计 = 各腿数量 × 单腿,逐个字段对", () => {
    const r = priceStrategy(legs, m), each = legs.map((l) => gk(l.cp, { ...m, K: l.K, sigma: l.sigma }));
    for (const k of ["price", "deltaSpot", "gamma", "vegaPct", "thetaDay"] as const) near(r[k], each.reduce((a, g, i) => a + legs[i].qty * g[k], 0), 1e-13, k);
  });
  it("现值曲线 = 移动即期后的价值减去现在的价值", () => {
    const value = (S: number) => legs.reduce((a, l) => a + l.qty * gkPrice(l.cp, { ...m, S, K: l.K, sigma: l.sigma }), 0);
    const got = valueCurve(legs, m, [7.0, 7.2, 7.4]);
    near(got[0], value(7.0) - value(7.2), 1e-13); near(got[1], 0, 1e-15); near(got[2], value(7.4) - value(7.2), 1e-13);
    expect(got[0]).toBeLessThan(-0.1); expect(got[2]).toBeGreaterThan(0.1);
  });
  it("看涨数量合计为零但有浮点残差时,不会多出一个天文数字的平衡点", () => {
    const at = (k: number): Leg[] => [[-0.3, 7.1], [0.1, 7.2], [0.2, 7.3]].map(([qty, K]) => ({ cp: "call", K, qty: qty * k, sigma: 0.055 }));
    const small = payoffStats(at(1), m), big = payoffStats(at(10), m);
    expect(small.breakevens).toHaveLength(1); near(small.breakevens[0], big.breakevens[0], 1e-9);
    expect([small.maxGain, small.maxLoss].every(Number.isFinite)).toBe(true);
  });
  it("右端斜率为零的四腿蝶式,盈亏两头都有限", () => {
    const s = payoffStats(preset("butterfly25", m, 0.055), m);
    expect(Number.isFinite(s.maxGain) && Number.isFinite(s.maxLoss)).toBe(true); expect(s.breakevens).toHaveLength(2);
  });
});

describe("情景矩阵与头寸簿", () => {
  it.each([[-0.02, -0.02, 0.001398973362, 0.029463944507, -39461.851927], [0.01, 0.01, 0.083102526187, 0.465026431948, 42241.700898], [0, 0.02, 0.067237248406, 0.368308997514, 26376.423117], [0.02, 0, 0.106822781228, 0.597654928279, 65961.955939]])(
    "即期 %d、波动率 %d 的一格(SciPy)", (ds, dv, price, delta, pnl) => {
      const [[c]] = ladder({ cp: "call", base: { ...m, K: 7.25, sigma: 0.055 }, spotShocks: [ds], volShocks: [dv], notional: 1e6 });
      near(c.r.price, price, 1e-11); near(c.r.deltaSpot, delta, 1e-11); near(c.pnl, pnl, 1e-4);
    });
  const pos = (over: Partial<Position> = {}): Position => ({ id: "a", ts: 0, pair: "USDCNY", side: "buy", cp: "call", K: 7.25, sigma: 0.06, notional: 1e6, note: "", ...over });
  const mkt = defaultMarket("USDCNY"), today = parseIso("2026-12-25");
  it("成交波动率与市场波动率两种口径、每日 theta(SciPy)", () => {
    const t = valueBook([pos()], mkt, today)[0].risk!, k = valueBook([pos()], mkt, today, "market")[0].risk!;
    near(t.pv, 47322.435248, 1e-4); near(k.pv, 40860.825289, 1e-4); near(t.theta, -267.306178, 1e-3); near(t.gamma, 120669.925808, 1e-3);
  });
  it("到期当天即期恰等于行权价:delta 记一半,不掉出合计", () => {
    const rows = valueBook([pos({ K: 7.2, expiry: "2026-12-25" }), pos({ K: 7.1999, expiry: "2026-12-25" })], mkt, today);
    expect(rows.map((r) => r.status)).toEqual(["live", "live"]); near(totalRisk(rows).delta, 1.5e6, 1e-6);
  });
});

describe("微笑", () => {
  it("10Δ 两翼:σ = ATM + BF ± RR/2,行权价处的 delta 正好 10%", () => {
    const rows = smileStrikes({ atm: 0.1, rr25: -0.01, bf25: 0.0025, rr10: -0.019, bf10: 0.009 }, 155, 0.005, 0.043, 0.5), at = (l: string) => rows.find((r) => r.label === l)!;
    near(at("10ΔC").sigma, 0.0995, 1e-15); near(at("10ΔP").sigma, 0.1185, 1e-15); near(at("25ΔC").sigma, 0.0975, 1e-15); near(at("25ΔP").sigma, 0.1075, 1e-15);
    for (const [l, cp, d] of [["10ΔC", "call", 0.1], ["10ΔP", "put", 0.1], ["25ΔC", "call", 0.25], ["25ΔP", "put", 0.25]] as const)
      near(Math.abs(gk(cp, { S: 155, K: at(l).strike, rd: 0.005, rf: 0.043, sigma: at(l).sigma, T: 0.5 }).deltaSpot), d, 1e-9, l);
  });
  it("PCHIP 内部区间与 SciPy 一致", () => {
    const f = pchip([0.1, 0.25, 0.5, 0.75, 0.9], [0.07, 0.062, 0.055, 0.058, 0.066]);
    near(f(0.4), 0.056559203366, 1e-12); near(f(0.6), 0.055559626571, 1e-12);
  });
  it("各货币对的 ATM 与两翼按自己的约定出行权价", () => {
    const row = (p: string, l: string) => { const q = defaultMarket(p), s = pairSmile(p, q)!, r = s.rows.find((x) => x.label === l)!; return { q, r, F: fwd(q.S, q.rd, q.rf, q.T) }; };
    const atm = (p: string) => { const { q, r, F } = row(p, "ATM"); return Math.log(r.strike / F) / (q.sigma ** 2 * q.T); };
    near(atm("USDCNY"), 0, 1e-12); near(atm("EURUSD"), 0.5, 1e-9); near(atm("USDJPY"), -0.5, 1e-9); near(atm("USDCNH"), -0.5, 1e-9);
    const wing = (p: string) => { const { q, r } = row(p, "25ΔC"); return { g: gk("call", { ...q, K: r.strike, sigma: r.sigma }), grow: Math.exp(q.rf * q.T) }; };
    near(wing("EURUSD").g.deltaSpot, 0.25, 1e-9); near(wing("USDJPY").g.deltaPA, 0.25, 1e-9);
    { const { g, grow } = wing("USDCNY"); near(g.deltaSpot * grow, 0.25, 1e-9); }
    { const { g, grow } = wing("USDCNH"); near(g.deltaPA * grow, 0.25, 1e-9); }
  });
  it("市场宽跨换算:Reiswich–Wystup 的两组报价,微笑重估宽跨等于论文印出的总价", () => {
    for (const [pair, conv, S, rd, rf, T, sigma, rr25, bf25, bfPaper, value, tol] of fx.strangle.rows as [string, "spot" | "pa-spot", ...number[]][]) {
      const s = buildSmile({ S, rd, rf, T, sigma, rr25, bf25 }, conv, false, "dns", "market")!, K = (cp: "call" | "put") => strikeFromDelta(cp, 0.25, S, rd, rf, sigma + bf25, T, conv);
      near((["call", "put"] as const).reduce((a, cp) => a + gkPrice(cp, { S, K: K(cp), rd, rf, sigma: s.vol(K(cp)), T }), 0), value, tol, pair);
      // 微笑 BF 随插值方法变:论文用抛物线,这里用 SABR。RR 小时一致;USDJPY 这组(RR −5.3%)论文 0.419%、这里 0.468%,都远离报价 0.184%
      near(s.bf25, bfPaper, pair === "EURUSD" ? 5e-6 : 6e-4, pair); expect(s.exact).toBe(true);
    }
  });
  it("市场宽跨换算:8 个货币对 × 全部期限,微笑重估宽跨与报价总价相等,RR 不变", () => {
    for (const c of PAIRS) for (const t of TENORS) {
      const q = { ...defaultMarket(c.symbol), T: t.days / 365 }, conv = defaultDelta(c, q.T), s = buildSmile(q, conv, false, c.atm, "market")!, ms = q.sigma + q.bf25;
      const K = (cp: "call" | "put") => strikeFromDelta(cp, 0.25, q.S, q.rd, q.rf, ms, q.T, conv);
      const total = (v: (k: number) => number) => gkPrice("call", { ...q, K: K("call"), sigma: v(K("call")) }) + gkPrice("put", { ...q, K: K("put"), sigma: v(K("put")) });
      near(total(s.vol), total(() => ms), 1e-9 * q.S, `${c.symbol} ${t.label}`); expect(s.exact, `${c.symbol} ${t.label}`).toBe(true);
      near(s.rows.find((r) => r.label === "25ΔC")!.sigma - s.rows.find((r) => r.label === "25ΔP")!.sigma, q.rr25, 1e-12);
    }
  });
});

describe("约定、掉期点、归因、时点", () => {
  it("掉期点与基差的量级和符号", () => {
    near(swapPoints(7.2, 7.157, 10000), -430, 1e-9); near(swapPoints(155, 153.2, 100), -180, 1e-9);
    near(impliedBasis(7.2, 7.2 * Math.exp((0.019 + 0.005 - 0.043) * 0.5), 0.019, 0.043, 0.5, "continuous"), 0.005, 1e-12);
  });
  it("归因逐项手算", () => {
    const r = pnlAttribution({ delta: 0.5, gamma: 2, vega: 1.4, vanna: 3, volga: 5, thetaDay: -0.0001, carryDay: 0.00005, dS: 0.02, dSigma: 0.005, days: 3, notional: 1e6 });
    for (const [k, v] of Object.entries({ delta: 10000, gamma: 400, vega: 7000, vanna: 300, volga: 62.5, theta: -300, carry: 150, explained: 17612.5 })) near(r[k as keyof typeof r]!, v, 1e-6, k);
  });
  it("默认 delta 约定与货币市场计息基准", () => {
    expect(PAIRS.map((c) => [c.symbol, defaultDelta(c, 0.25), defaultDelta(c, 1), defaultDelta(c, 2), c.atm, c.bf].join(" "))).toEqual([
      "USDCNY forward forward forward atmf smile", "USDCNH pa-forward pa-forward pa-forward dns market", "EURUSD spot spot forward dns market", "USDJPY pa-spot pa-spot pa-forward dns market",
      "GBPUSD spot spot forward dns market", "AUDUSD spot spot forward dns market", "USDHKD pa-forward pa-forward pa-forward dns market", "CUSTOM spot spot forward dns smile",
    ]);
    expect(["GBP", "AUD", "HKD", "JPY"].map(mmBasis)).toEqual(Array(4).fill("ACT/365")); expect(["USD", "EUR", "CHF"].map(mmBasis)).toEqual(Array(3).fill("ACT/360"));
    expect(pairConv("USDJPY").pipFactor).toBe(100);
  });
  it.each([["ldn-fix", "16:00", "15:00"], ["ny-close", "22:00", "21:00"], ["ny-cut", "15:00", "14:00"], ["ecb-fix", "13:10", "12:10"], ["tokyo-cut", "06:00", "06:00"], ["pboc-fix", "01:15", "01:15"]])(
    "%s:冬令时 UTC %s、夏令时 UTC %s", (id, winter, summer) => {
      const k = KEY_TIMES.find((x) => x.id === id)!, utc = (at: number) => new Date(nextOccurrence(k, at)).toISOString().slice(11, 16);
      expect([utc(Date.UTC(2027, 0, 12)), utc(Date.UTC(2027, 6, 13))]).toEqual([winter, summer]);
    });
});

describe("障碍的数值希腊字母", () => {
  const c = { S: 7.2, K: 7.2, B: 7.05, rd: 0.019, rf: 0.043, sigma: 0.055, T: 0.25 };
  it("离散观察:价格、delta 都按离散监控自己的价格差分,不再等于平移后的连续价", () => {
    const g = barrierGreeks("call", "down", "out", c, 12), at = (S: number) => barrierPrice("call", "down", "out", { ...c, S }, 12);
    near(g.price, at(c.S), 1e-15); near(g.delta, (at(7.2001) - at(7.1999)) / 0.0002, 1e-6);
    expect(g.price).toBeGreaterThan(barrierGreeks("call", "down", "out", c).price + 1e-4);
    expect(Math.abs(g.price - barrierPrice("call", "down", "out", { ...c, B: bgkAdjustedBarrier(c.B, c.S, c.sigma, c.T, 12, "down") }))).toBeGreaterThan(1e-6);
  });
  it("即期正好在障碍上:敲出全为零,敲入等于香草", () => {
    const on = { ...c, S: 7.05 }, out = barrierGreeks("call", "down", "out", on), inn = barrierGreeks("call", "down", "in", on), v = gk("call", on);
    expect([out.price, out.delta, out.gamma, out.vegaPct].map(Math.abs)).toEqual([0, 0, 0, 0]);
    near(inn.price, v.price, 1e-15); near(inn.delta, v.deltaSpot, 1e-15); near(inn.gamma, v.gamma, 1e-15); near(inn.vegaPct, v.vegaPct, 1e-15);
  });
  it("低波动、一天到期:障碍远在天边时与香草一致,步长不能跨过整个分布", () => {
    const x = { S: 7.8, K: 7.803, B: 7.85, rd: 0.036, rf: 0.043, sigma: 0.005, T: 1 / 365 }, g = barrierGreeks("call", "up", "out", x), v = gk("call", x);
    near(g.delta, v.deltaSpot, 1e-4); near(g.gamma / v.gamma, 1, 1e-3);
  });
});
