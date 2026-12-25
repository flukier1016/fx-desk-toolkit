import { describe, it, expect } from "vitest";
import { lines, pillarLadder, spotLadder } from "./ladders";
import { totalRisk, valueBook, type Position } from "./book";
import { buildVolCurve, type VolNode } from "./volterm";
import { gkPrice } from "./gk";
import { defaultMarket } from "./marketState";
import { addDays, parseIso, toIso } from "./dates";

const near = (a: number, b: number, tol: number, msg?: string) => expect(Math.abs(a - b), `${msg ?? ""} ${a} vs ${b}`).toBeLessThanOrEqual(tol);
const today = parseIso("2026-12-25"), m = defaultMarket("USDCNY");
const node = (label: string, days: number, vol: number): VolNode => ({ label, day: addDays(today, days), vol });
const nodes = [node("1W", 7, 0.05), node("1M", 31, 0.053), node("3M", 91, 0.055), node("6M", 182, 0.058), node("1Y", 365, 0.06)];
const pos = (days: number | null, over: Partial<Position> = {}): Position => ({
  id: String(days), ts: 0, pair: "USDCNY", side: "buy", cp: "call", K: 7.2, sigma: 0.06, notional: 1e6, note: "", expiry: days === null ? undefined : toIso(addDays(today, days)), ...over,
});
// 期限落在各段中间、正好在节点上、最前和最后一点之外都有;买卖、看涨看跌、行权价交错
const book = [3, 7, 20, 31, 45, 91, 120, 182, 250, 365, 500].map((d, i) => pos(d, { side: i % 3 ? "buy" : "sell", cp: i % 2 ? "put" : "call", K: 7 + 0.05 * i, sigma: 0.05 + 0.002 * i, notional: 1e6 * (1 + i) }));
const events = new Map([[addDays(today, 33), 4]]);

describe("分桶 vega", () => {
  it("期限点的偏导 = 只动这一点时曲线的变化(带周末和事件权重,含两端之外)", () => {
    const c = buildVolCurve(today, nodes, 0.3, events)!, h = 1e-6;
    for (const d of [1, 3, 7, 12, 31, 33, 45, 91, 200, 365, 500]) c.sens(addDays(today, d)).forEach((s, i) => {
      const at = (x: number) => buildVolCurve(today, nodes.map((n, k) => (k === i ? { ...n, vol: n.vol + x } : n)), 0.3, events)!.vol(addDays(today, d));
      near(s, (at(h) - at(-h)) / (2 * h), 1e-6, `${d} 天 → ${nodes[i].label}`);
    });
  });
  it("只动一个期限点,整本全部重估:一阶损益等于这一桶的 vega", () => {
    const c = buildVolCurve(today, nodes, 0.3, events)!, rows = pillarLadder(lines(book, m, today, (_, d) => c.vol(d)), m, today, nodes, c), h = 1e-5;
    nodes.forEach((_, i) => {
      const pv = (x: number) => {
        const k = buildVolCurve(today, nodes.map((n, j) => (j === i ? { ...n, vol: n.vol + x } : n)), 0.3, events)!;
        return book.reduce((a, p) => { const day = parseIso(p.expiry!); return a + (p.side === "buy" ? 1 : -1) * p.notional * gkPrice(p.cp, { ...m, K: p.K, sigma: k.vol(day), T: (day - today) / 86_400_000 / 365 }); }, 0);
      };
      near(rows[i].vega, ((pv(h) - pv(-h)) / (2 * h)) * 0.01, 0.05, nodes[i].label);
    });
  });
  it("曲线是平的、不加权:各点之和等于总 vega", () => {
    const flat = nodes.map((n) => ({ ...n, vol: 0.055 })), c = buildVolCurve(today, flat)!, inside = book.slice(0, 10);
    const rows = pillarLadder(lines(inside, m, today, (_, d) => c.vol(d)), m, today, flat, c);
    near(rows.reduce((a, r) => a + r.vega, 0), totalRisk(valueBook(inside, { ...m, sigma: 0.055 }, today, "market")).vega, 1e-6);
  });
  it("45 天的头寸夹在 1M 和 3M 之间:两边的份额(手算)与 vega(SciPy)", () => {
    const c = buildVolCurve(today, nodes)!, rows = pillarLadder(lines([pos(45)], m, today, (_, d) => c.vol(d)), m, today, nodes, c);
    near(rows[1].vega, 5149.227986, 1e-3); near(rows[2].vega, 4773.960742, 1e-3); expect([rows[0], rows[3], rows[4]].every((r) => r.vega === 0)).toBe(true);
    near(rows[1].weighted, 7322.452451, 1e-3); near(rows[2].weighted, 6788.804192, 1e-3); // 按这笔自己的 45 天折,不按期限点的天数
  });
  it("只有 1W、2W 两个期限点,364 天的头寸:份额一正一负,折 3M 的合计仍是总 vega 的一半(SciPy)", () => {
    const two = [node("1W", 7, 0.05), node("2W", 14, 0.05)], c = buildVolCurve(today, two)!, rows = pillarLadder(lines([pos(364, { notional: 1e7 })], m, today, (_, d) => c.vol(d)), m, today, two, c);
    near(rows[0].vega, -238318.765, 0.01); near(rows[1].vega, 486170.281, 0.01); near(rows[0].weighted + rows[1].weighted, 123925.758, 0.01);
  });
  it("gamma、theta、笔数按到期段归类,加总等于头寸簿的合计", () => {
    const c = buildVolCurve(today, nodes)!, rows = pillarLadder(lines(book, m, today, (p) => p.sigma), m, today, nodes, c), t = totalRisk(valueBook(book, m, today));
    expect(rows.map((r) => [r.label, r.n])).toEqual([["1W", 2], ["1M", 2], ["3M", 2], ["6M", 2], ["1Y", 2], ["1Y 以后", 1]]);
    near(rows.reduce((a, r) => a + r.gamma, 0), t.gamma, 1e-6); near(rows.reduce((a, r) => a + r.theta, 0), t.theta, 1e-6);
  });
});

describe("即期阶梯", () => {
  const ls = lines(book, m, today, (p) => p.sigma);
  it("中间一格损益为零,各希腊字母等于头寸簿的合计", () => {
    const [r] = spotLadder(ls, m, [0]), t = totalRisk(valueBook(book, m, today));
    expect(r.pnl).toBe(0); expect(r.hedged).toBe(0); for (const k of ["pv", "delta", "gamma", "vega", "theta"] as const) near(r[k], t[k], 1e-6, k);
  });
  it("delta 是损益对即期的导数,gamma 是 delta 的导数", () => {
    const h = 1e-5;
    for (const s of [-0.03, -0.01, 0, 0.02]) {
      const [a, b, c] = spotLadder(ls, m, [s - h, s, s + h]);
      near((c.pnl - a.pnl) / (2 * h * m.S), b.delta, Math.abs(b.delta) * 1e-5 + 1); near(((c.delta - a.delta) / (2 * h * m.S)) * b.S * 0.01, b.gamma, Math.abs(b.gamma) * 1e-4 + 1);
    }
  });
  it("对冲掉现有 delta 之后:小幅变动的损益 = 一半 gamma × 变动的平方,涨跌对称", () => {
    const h = 1e-4, [a, b] = spotLadder(ls, m, [-h, h]), [z] = spotLadder(ls, m, [0]), half = 0.5 * (z.gamma / (m.S * 0.01)) * (h * m.S) ** 2;
    near(a.hedged, half, Math.abs(half) * 0.01); near(b.hedged, half, Math.abs(half) * 0.01);
  });
  it("两笔头寸、即期跌 1%(SciPy)", () => {
    const two = lines([pos(90, { K: 7.25 }), pos(180, { cp: "put", K: 7, side: "sell", sigma: 0.07, notional: 2e6 })], m, today, (p) => p.sigma), [r] = spotLadder(two, m, [-0.01]);
    near(r.pnl, -76311.252734, 1e-3); near(r.hedged, -1346.530247, 1e-3); near(r.delta, 1083650.473096, 1e-3); near(r.gamma, -57314.091343, 1e-3); near(r.vega, -28129.441671, 1e-3);
  });
  it("别的货币对、已到期、到期日读不懂的不算;今天到期的只剩内在价值;没填到期日的跟随 T", () => {
    const got = lines([pos(30, { pair: "USDJPY" }), pos(-1), pos(5, { expiry: "2026-02-30" }), pos(0, { K: 7 }), pos(null)], m, today, (p) => p.sigma);
    expect(got.map((l) => l.days)).toEqual([0, m.T * 365]);
    const [r] = spotLadder([got[0]], m, [0]); near(r.pv, 0.2e6, 1e-6); near(r.delta, 1e6, 1e-6); expect([r.gamma, r.vega].map(Math.abs)).toEqual([0, 0]);
  });
  it("周末权重填 0、又在周六到期:σ 为 0,按折现后的内在价值算进去(手算),不漏掉", () => {
    const c = buildVolCurve(today, nodes, 0)!, one = lines([pos(1, { K: 7.1 })], m, today, (_, d) => c.vol(d)), [r] = spotLadder(one, m, [0]);
    expect(one[0].sigma).toBe(0); near(r.pv, 99521.410205, 1e-5); near(r.delta, 999882.198720, 1e-5);
    expect(pillarLadder(one, m, today, nodes, c).map((x) => [x.vega, x.weighted])).toEqual(nodes.concat(nodes[0]).map(() => [0, 0]));
  });
  it("没填到期日的头寸:T 折出来不是整天,现值和希腊字母也与头寸簿相同", () => {
    for (const T of [0.01, 0.02, 1 / 12, 0.25]) {
      const mk = { ...m, T }, [r] = spotLadder(lines([pos(null)], mk, today, (p) => p.sigma), mk, [0]), t = totalRisk(valueBook([pos(null)], mk, today));
      for (const k of ["pv", "delta", "gamma", "vega", "theta"] as const) near(r[k], t[k], 1e-6 * Math.abs(t[k]), `T ${T} ${k}`);
    }
    expect(lines([pos(null)], { ...m, T: 0.01 }, today, (p) => p.sigma)[0]).toMatchObject({ days: 3.65, day: addDays(today, 4) }); // 估值用 3.65 天,查曲线取整到第 4 天
  });
  it("今天到期的头寸:曲线在今天没有 σ,笔数照记,各期限点都是有限的数;没有明天,theta 为零", () => {
    expect(spotLadder(lines([pos(0, { K: 7 })], m, today, (p) => p.sigma), m, [0])[0].theta).toBe(0); expect(spotLadder(lines([pos(1, { K: 7 })], m, today, (p) => p.sigma), m, [0])[0].theta).not.toBe(0);
    const c = buildVolCurve(today, nodes)!, ls = lines([pos(0, { K: 7 })], m, today, (_, d) => c.vol(d)), rows = pillarLadder(ls, m, today, nodes, c);
    expect(ls).toHaveLength(1); expect(rows.map((r) => r.n)).toEqual([1, 0, 0, 0, 0, 0]); expect(rows.every((r) => [r.vega, r.weighted, r.gamma, r.theta].every(Number.isFinite))).toBe(true);
  });
  it("买一笔卖一笔同样的合约,处处为零", () => {
    for (const r of spotLadder(lines([pos(60), pos(60, { side: "sell" })], m, today, (p) => p.sigma), m, [-0.02, 0, 0.02])) expect([r.pnl, r.delta, r.gamma, r.vega, r.theta].map(Math.abs)).toEqual([0, 0, 0, 0, 0]);
  });
});
