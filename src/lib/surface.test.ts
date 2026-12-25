import { describe, it, expect } from "vitest";
import { buildSmile, pairSmile } from "./surface";
import { PAIRS, defaultDelta } from "./conventions";
import { defaultMarket } from "./marketState";
import { gk, gkPrice, strikeFromDelta, type CP, type DeltaConv } from "./gk";
import { payoffCurve, payoffStats, preset, priceStrategy, valueCurve, type Leg } from "./strategy";

const near = (a: number, b: number, tol: number, msg = "") => expect(Math.abs(a - b), `${msg} ${a} vs ${b}`).toBeLessThanOrEqual(tol);
const m = defaultMarket("USDCNY");

describe("由报价到微笑", () => {
  it("三个报价点按行权价取回原来的波动率", () => {
    for (const pair of ["USDCNY", "USDJPY", "EURUSD"]) {
      const q = defaultMarket(pair), s = buildSmile(q, pair === "USDJPY" ? "pa-spot" : "spot", true)!;
      expect(s.exact).toBe(true); expect(s.rows).toHaveLength(5);
      for (const l of ["25ΔP", "ATM", "25ΔC"]) { const r = s.rows.find((x) => x.label === l)!; near(s.vol(r.strike), r.sigma, 1e-9, `${pair} ${l}`); }
    }
  });
  it("报价缺失、期限为零、翼波动率算成负数时返回 null,不给假曲线", () => {
    for (const bad of [{ rr25: NaN }, { T: 0 }, { sigma: -0.1 }, { S: 0 }, { bf25: -0.2 }]) expect(buildSmile({ ...m, ...bad }, "spot"), JSON.stringify(bad)).toBeNull();
    expect(buildSmile({ ...m, rr10: NaN }, "spot", true)!.rows).toHaveLength(3); // 10Δ 没填就只用三点
  });
  it("页面共用的入口按货币对的约定换算 BF:离岸报的是市场宽跨,境内人民币原样用", () => {
    for (const c of PAIRS) {
      const q = { ...defaultMarket(c.symbol), T: 1, rr25: -0.02, bf25: 0.005 }, s = pairSmile(c.symbol, q)!;
      expect(Math.abs(s.bf25 - 0.005) > 1e-6, c.symbol).toBe(c.bf === "market"); expect(s.bf25, c.symbol).toBe(buildSmile(q, defaultDelta(c, 1), false, c.atm, c.bf)!.bf25);
    }
    expect(new Set(PAIRS.map((c) => c.bf))).toEqual(new Set(["market", "smile"]));
  });
  it("曲线穿过三个报价点、宽跨的价却没对上(这里只差千万分之一个波动率):exact 是 false", () => {
    const q = { S: 1, rd: 0.02, rf: 0.02, T: 3, sigma: 0.15, rr25: -0.105, bf25: 0.00075 }, s = buildSmile(q, "spot", false, "dns", "market")!, ms = q.sigma + q.bf25;
    expect(buildSmile({ ...q, bf25: s.bf25 }, "spot")!.exact).toBe(true); // 三个点本身是穿过的
    const legs = (["call", "put"] as const).map((cp) => ({ cp, K: strikeFromDelta(cp, 0.25, q.S, q.rd, q.rf, ms, q.T, "spot") }));
    const off = legs.reduce((a, l) => a + gkPrice(l.cp, { ...q, K: l.K, sigma: s.vol(l.K) }) - gkPrice(l.cp, { ...q, K: l.K, sigma: ms }), 0) / legs.reduce((a, l) => a + gk(l.cp, { ...q, K: l.K, sigma: ms }).vega, 0);
    expect(Math.abs(off)).toBeGreaterThan(1e-8); expect(s.exact).toBe(false);
  });
});

describe("10Δ 市场宽跨换算成两翼均值", () => {
  const base = { S: 155, rd: 0.005, rf: 0.045, T: 1, sigma: 0.1, rr25: -0.01, bf25: 0.0025, rr10: -0.019, bf10: 0.009 };
  const QS: [typeof base, DeltaConv][] = [[base, "pa-forward"], [{ ...base, rr25: -0.025, rr10: -0.05, bf25: 0.003, bf10: 0.013 }, "pa-forward"], [{ S: 1.08, rd: 0.045, rf: 0.025, T: 0.25, sigma: 0.075, rr25: -0.003, bf25: 0.002, rr10: -0.0055, bf10: 0.0065 }, "spot"],
    [{ S: 7.2, rd: 0.019, rf: 0.043, T: 1, sigma: 0.055, rr25: 0.008, bf25: 0.003, rr10: 0.017, bf10: 0.01 }, "forward"], [{ S: 0.95, rd: -0.0075, rf: -0.005, T: 0.5, sigma: 0.06, rr25: -0.004, bf25: 0.002, rr10: -0.0075, bf10: 0.0068 }, "forward"]];
  const root = (f: (x: number) => number, lo: number, hi: number) => { const s = Math.sign(f(lo)); for (let i = 0; i < 200; i++) { const c = (lo + hi) / 2; if (Math.sign(f(c)) === s) lo = c; else hi = c; } return (lo + hi) / 2; };
  /** 市场宽跨的两个行权价:两条腿都用 ATM + BF */
  const strangle = (q: typeof base, conv: DeltaConv, ms: number) => (["call", "put"] as const).map((cp) => ({ cp, K: strikeFromDelta(cp, 0.1, q.S, q.rd, q.rf, ms, q.T, conv) }));
  const worth = (q: typeof base, legs: { cp: CP; K: number }[], vol: (K: number) => number) => legs.reduce((a, l) => a + gkPrice(l.cp, { ...q, K: l.K, sigma: vol(l.K) }), 0);
  it("报价本来就在 SABR 上:换算回 SABR 自己的两翼,与 25Δ 到 10Δ 之间怎么插值无关", () => {
    for (const [q, conv] of QS) {
      const s = buildSmile(q, conv, false, "dns", "market")!, atm = s.rows.find((r) => r.label === "ATM")!.sigma;
      const wing = (cp: CP) => { // SABR 上 delta 正好 10% 的点
        const f = (v: number) => s.vol(strikeFromDelta(cp, 0.1, q.S, q.rd, q.rf, v, q.T, conv)) - v; return root(f, 0.2 * q.sigma, 4 * q.sigma);
      };
      const [c, p] = [wing("call"), wing("put")];
      const ms = root((v) => { const legs = strangle(q, conv, v); return worth(q, legs, () => v) - worth(q, legs, s.vol); }, 0.5 * q.sigma, 3 * q.sigma);
      const back = buildSmile({ ...q, rr10: c - p, bf10: ms - atm }, conv, true, "dns", "market")!;
      near(back.bf10!, (c + p) / 2 - atm, 1e-9, conv);
      for (const [l, v] of [["10ΔC", c], ["10ΔP", p]] as const) { const r = back.rows.find((x) => x.label === l)!; near(r.sigma, v, 1e-9); near(s.vol(r.strike), v, 1e-9); }
    }
  });
  it("换算后的微笑给这笔宽跨定的价等于报价;25Δ 以内的曲线不动", () => {
    for (const [q, conv] of QS) {
      const s = buildSmile(q, conv, true, "dns", "market")!, K = (l: string) => Math.log(s.rows.find((r) => r.label === l)!.strike), sig = (l: string) => s.rows.find((r) => r.label === l)!.sigma;
      const vol = (k: number) => { // 25Δ 以外按 ln K 线性补齐 10Δ 报价与 SABR 的差
        const x = Math.log(k), w = x > K("25ΔC") ? "C" : x < K("25ΔP") ? "P" : null;
        return s.vol(k) + (w ? ((sig(`10Δ${w}`) - s.vol(Math.exp(K(`10Δ${w}`)))) * (x - K(`25Δ${w}`))) / (K(`10Δ${w}`) - K(`25Δ${w}`)) : 0);
      };
      const legs = strangle(q, conv, q.sigma + q.bf10), vega = legs.reduce((a, l) => a + gk(l.cp, { ...q, K: l.K, sigma: q.sigma + q.bf10 }).vega, 0);
      near((worth(q, legs, vol) - worth(q, legs, () => q.sigma + q.bf10)) / vega, 0, 1e-11);
      near(sig("10ΔC") - sig("10ΔP"), q.rr10, 1e-15); near((sig("10ΔC") + sig("10ΔP")) / 2 - sig("ATM"), s.bf10!, 1e-15);
      expect(s.sabr).toEqual(buildSmile(q, conv, false, "dns", "market")!.sabr);
    }
  });
  it("另写的二分法得到同样的数;两翼均值口径不换算;微笑全平时为零", () => {
    near(buildSmile(QS[0][0], "pa-forward", true, "dns", "market")!.bf10!, 0.0093138119, 1e-10);
    near(buildSmile(QS[1][0], "pa-forward", true, "dns", "market")!.bf10!, 0.0137074382, 1e-10);
    expect(buildSmile(QS[0][0], "pa-forward", true, "dns", "smile")!.bf10).toBe(0.009);
    near(buildSmile({ ...base, rr25: 0, bf25: 0, rr10: 0, bf10: 0 }, "forward", true, "dns", "market")!.bf10!, 0, 1e-12);
  });
  it("10Δ 推不出来时只作废那两行,25Δ 的曲线照常", () => {
    for (const bad of [{ bf10: -0.2 }, { rr10: 0.18 }]) {
      const s = buildSmile({ ...base, ...bad }, "pa-forward", true, "dns", "market")!;
      expect(s.bf10, JSON.stringify(bad)).toBeNaN(); expect(s.exact).toBe(true); expect(s.rows).toHaveLength(5);
      for (const l of ["10ΔP", "10ΔC"]) expect(s.rows.find((r) => r.label === l)!.strike).toBeNaN();
    }
  });
});

describe("到期损益的平衡点与极值", () => {
  const stats = (legs: Leg[]) => payoffStats(legs, m);
  it("单腿看涨:平衡点 = K + 权利金,亏损封顶在权利金,盈利无上限", () => {
    const leg: Leg = { cp: "call", K: 7.25, qty: 1, sigma: 0.06 }, p = gkPrice("call", { ...m, K: 7.25, sigma: 0.06 }), s = stats([leg]);
    expect(s.breakevens).toHaveLength(1); near(s.breakevens[0], 7.25 + p, 1e-12); near(s.maxLoss, -p, 1e-15); expect(s.maxGain).toBe(Infinity);
    const w = stats([{ ...leg, qty: -1 }]); expect(w.maxLoss).toBe(-Infinity); near(w.maxGain, p, 1e-15); near(w.breakevens[0], 7.25 + p, 1e-12);
  });
  it("每个预设:平衡点处损益为零;在行权价网格上看到的最大最小值和 stats 一致", () => {
    for (const id of ["straddle", "strangle25", "rr25", "butterfly25", "seagull"] as const) {
      const legs = preset(id, m, m.sigma), s = stats(legs), prem = priceStrategy(legs, m).price;
      const pnl = (x: number) => legs.reduce((a, l) => a + l.qty * Math.max(l.cp === "call" ? x - l.K : l.K - x, 0), 0) - prem;
      expect(s.breakevens.length, id).toBeGreaterThanOrEqual(1);
      for (const b of s.breakevens) near(pnl(b), 0, 1e-12, id);
      const seen = [0, ...legs.map((l) => l.K)].map(pnl);
      if (Number.isFinite(s.maxGain)) near(s.maxGain, Math.max(...seen), 1e-12, id);
      if (Number.isFinite(s.maxLoss)) near(s.maxLoss, Math.min(...seen), 1e-12, id);
      const curve = payoffCurve(legs, m, 401, 0.2).map((p) => p.pnl);
      expect(Math.max(...curve)).toBeLessThanOrEqual(s.maxGain + 1e-12); expect(Math.min(...curve)).toBeGreaterThanOrEqual(s.maxLoss - 1e-12);
    }
  });
  it("看涨价差:盈亏两端都封顶,平衡点只有一个", () => {
    const s = stats([{ cp: "call", K: 7.2, qty: 1, sigma: 0.055 }, { cp: "call", K: 7.4, qty: -1, sigma: 0.055 }]);
    expect(s.breakevens).toHaveLength(1); expect(s.maxGain).toBeGreaterThan(0); near(s.maxGain - s.maxLoss, 0.2, 1e-12);
  });
  it("今日价值曲线:在当前即期处为零,到期前高于到期损益(买入凸性)", () => {
    const legs = preset("straddle", m, m.sigma), xs = [m.S * 0.97, m.S, m.S * 1.03], v = valueCurve(legs, m, xs);
    near(v[1], 0, 1e-15);
    const prem = priceStrategy(legs, m).price;
    expect(v[1]).toBeGreaterThan(legs.reduce((a, l) => a + Math.max(l.cp === "call" ? m.S - l.K : l.K - m.S, 0), 0) - prem);
  });
});
