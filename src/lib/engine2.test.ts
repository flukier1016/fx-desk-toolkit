/** 新引擎模块的不变量测试:数字/触碰、策略、情景矩阵、约定、自检器 */
import { describe, it, expect } from "vitest";
import { cashDigital, assetDigital, smileDigital, oneTouch, noTouch, hitProbability } from "./digital";
import { gkPrice, gk, type GKInputs } from "./gk";
import { priceStrategy, payoffCurve, preset } from "./strategy";
import { autoVolStep, ladder, defaultSpotShocks, defaultVolShocks } from "./ladder";
import { PAIRS, pairConv, yearFrac } from "./conventions";
import { runSelfTests } from "./selftest";

const near = (a: number, b: number, tol = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(tol);
const b: GKInputs = { S: 7.2, K: 7.25, rd: 0.019, rf: 0.043, sigma: 0.055, T: 0.25 };

describe("数字期权", () => {
  it("现金数字对称: C+P = e^{-rd T}", () => {
    near(cashDigital("call", b) + cashDigital("put", b), Math.exp(-b.rd * b.T), 1e-12);
  });
  it("资产数字对称: C+P = S e^{-rf T}", () => {
    near(assetDigital("call", b) + assetDigital("put", b), b.S * Math.exp(-b.rf * b.T), 1e-12);
  });
  it("复制关系: 香草call = 资产数字call − K·现金数字call", () => {
    near(gkPrice("call", b), assetDigital("call", b) - b.K * cashDigital("call", b), 1e-12);
  });

  const smiles: [string, (K: number) => number][] = [
    ["全平", () => 0.055], ["看涨贵", (K) => 0.055 + 0.12 * Math.log(K / 7.2) + 0.9 * Math.log(K / 7.2) ** 2], ["看跌贵", (K) => 0.055 - 0.12 * Math.log(K / 7.2) + 0.9 * Math.log(K / 7.2) ** 2],
  ];
  const onSmile = (cp: "call" | "put", K: number, vol: (K: number) => number) => gkPrice(cp, { ...b, K, sigma: vol(K) });
  it.each(smiles)("微笑上的数字(%s):看涨加看跌等于贴现因子;看涨 = 资产数字 − K·现金数字", (_, vol) => {
    for (const K of [6.9, 7.1, 7.25, 7.5]) {
      const m = { ...b, K }, f = (cp: "call" | "put", c: "dom" | "for") => smileDigital(cp, m, vol, c);
      near(f("call", "dom") + f("put", "dom"), Math.exp(-b.rd * b.T), 1e-12);
      near(f("call", "for") + f("put", "for"), b.S * Math.exp(-b.rf * b.T), 1e-12);
      near(f("call", "for") - K * f("call", "dom"), onSmile("call", K, vol), 1e-12);
      near(K * f("put", "dom") - f("put", "for"), onSmile("put", K, vol), 1e-12);
    }
  });
  it.each(smiles)("微笑上的数字(%s):一串数字加起来就是看涨价差", (_, vol) => {
    const lo = 7.0, hi = 7.5, n = 200, h = (hi - lo) / n; // ∫ 数字看涨(K) dK = C(lo) − C(hi),辛普森求和
    let sum = 0;
    for (let i = 0; i <= n; i++) sum += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * smileDigital("call", { ...b, K: lo + i * h }, vol);
    near((sum * h) / 3, onSmile("call", lo, vol) - onSmile("call", hi, vol), 1e-9);
  });
  it("微笑全平时退回单一波动率的公式;看涨贵时数字看涨比代入 σ(K) 便宜,看跌贵时反过来", () => {
    const [[, flat], [, up], [, dn]] = smiles, naive = (vol: (K: number) => number) => cashDigital("call", { ...b, sigma: vol(b.K) });
    near(smileDigital("call", b, flat), cashDigital("call", b), 1e-13);
    near(smileDigital("put", b, flat, "for"), assetDigital("put", b), 1e-12);
    expect(naive(up) - smileDigital("call", b, up)).toBeGreaterThan(0.01); // 差一个 vega·∂σ/∂K,3 个月 1% 以上
    expect(smileDigital("call", b, dn) - naive(dn)).toBeGreaterThan(0.01);
  });
  it("微笑陡到概率密度为负时停在 0 和全额之间;输入缺失返回 NaN", () => {
    const wild = (K: number) => 0.055 + 4 * Math.log(K / 7.2);
    expect(smileDigital("call", { ...b, K: 7.3 }, wild)).toBe(0);
    expect(smileDigital("put", { ...b, K: 7.3 }, wild)).toBe(Math.exp(-b.rd * b.T));
    expect(smileDigital("call", { ...b, K: NaN }, smiles[1][1])).toBeNaN();
  });
});

describe("触碰期权", () => {
  it("互补: OT+NT = e^{-rd T}(上下障碍都成立)", () => {
    for (const H of [7.0, 7.4]) {
      near(oneTouch(b.S, H, b.rd, b.rf, b.sigma, b.T) + noTouch(b.S, H, b.rd, b.rf, b.sigma, b.T), Math.exp(-b.rd * b.T), 1e-12);
    }
  });
  it("边界: S=H → 触碰概率=1;障碍极远 → 概率→0", () => {
    near(hitProbability(7.2, 7.2, b.rd, b.rf, b.sigma, b.T), 1, 1e-12);
    expect(hitProbability(7.2, 3.0, b.rd, b.rf, b.sigma, b.T)).toBeLessThan(1e-10);
    expect(hitProbability(7.2, 20.0, b.rd, b.rf, b.sigma, b.T)).toBeLessThan(1e-10);
  });
  it("单调: 障碍越近触碰概率越大", () => {
    const p1 = hitProbability(7.2, 7.1, b.rd, b.rf, b.sigma, b.T);
    const p2 = hitProbability(7.2, 7.0, b.rd, b.rf, b.sigma, b.T);
    expect(p1).toBeGreaterThan(p2);
  });
});

describe("策略引擎", () => {
  const m = { S: b.S, rd: b.rd, rf: b.rf, T: b.T };
  it("可加性: 组合 = Σ qty×单腿(价格与各希腊字母)", () => {
    const legs = [
      { cp: "call" as const, K: 7.25, qty: 2, sigma: 0.055 },
      { cp: "put" as const, K: 7.15, qty: -1, sigma: 0.06 },
    ];
    const s = priceStrategy(legs, m);
    const c = gk("call", { ...b, K: 7.25 });
    const p = gk("put", { ...b, K: 7.15, sigma: 0.06 });
    near(s.price, 2 * c.price - p.price, 1e-12);
    near(s.deltaSpot, 2 * c.deltaSpot - p.deltaSpot, 1e-12);
    near(s.vegaPct, 2 * c.vegaPct - p.vegaPct, 1e-12);
  });
  it("RR 预设: 两腿 |Δ|≈0.25", () => {
    const legs = preset("rr25", m, 0.055);
    for (const l of legs) {
      const r = gk(l.cp, { ...b, K: l.K });
      near(Math.abs(r.deltaSpot), 0.25, 1e-6);
    }
  });
  it("到期损益曲线: 跨式在两端为正、行权价处最低(等于−权利金)", () => {
    const legs = preset("straddle", m, 0.055);
    const curve = payoffCurve(legs, m, 101, 0.1);
    const mid = curve.reduce((a, c) => (Math.abs(c.S - legs[0].K) < Math.abs(a.S - legs[0].K) ? c : a));
    const prem = priceStrategy(legs, m).price;
    near(mid.pnl, -prem, prem * 0.05 + 1e-4);
    expect(curve[0].pnl).toBeGreaterThan(mid.pnl);
    expect(curve[curve.length - 1].pnl).toBeGreaterThan(mid.pnl);
  });
});

describe("情景矩阵", () => {
  it("中心格 = 基准(PnL=0);spot上移看涨PnL为正", () => {
    const g = ladder({ cp: "call", base: b, spotShocks: defaultSpotShocks, volShocks: defaultVolShocks, notional: 1e6 });
    const midRow = g[Math.floor(g.length / 2)];
    const mid = midRow[Math.floor(midRow.length / 2)];
    near(mid.pnl, 0, 1e-9);
    expect(midRow[midRow.length - 1].pnl).toBeGreaterThan(0);
    expect(midRow[0].pnl).toBeLessThan(0);
  });
  it("波动率档距的默认值:每个货币对的最低档都在 0 以上", () => {
    for (const p of PAIRS) expect(2 * autoVolStep(p.init.atm / 100), p.symbol).toBeLessThanOrEqual(p.init.atm / 2);
    expect([0.055, 0.04, 0.03, 0.01, 0.002, NaN].map(autoVolStep)).toEqual([1, 1, 0.5, 0.25, 0.05, 1]);
  });
});

describe("约定注册表", () => {
  it("USDJPY pip=100 且 PA;未知对回退 CUSTOM", () => {
    expect(pairConv("USDJPY").pipFactor).toBe(100);
    expect(pairConv("USDJPY").premiumAdjusted).toBe(true);
    expect(pairConv("XXXYYY").symbol).toBe("CUSTOM");
  });
  it("计息基准", () => {
    near(yearFrac(91, "ACT/365"), 91 / 365, 1e-15);
    near(yearFrac(90, "ACT/360"), 0.25, 1e-15);
  });
});

describe("浏览器自检器(同源不变量)", () => {
  it("26 项全部通过", () => {
    const r = runSelfTests();
    expect(r.length).toBe(26);
    for (const c of r) expect(c.pass, c.name).toBe(true);
  });
});
