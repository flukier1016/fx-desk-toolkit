import { describe, it, expect } from "vitest";
import { buildSmile } from "./surface";
import { defaultMarket } from "./marketState";
import { gkPrice } from "./gk";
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
