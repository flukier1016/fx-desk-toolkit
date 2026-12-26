/** 边界与退化:T→0、σ→0、NaN、深度实值/虚值、负利率、PA delta 的峰值与多解。
 *  这些角落在正常参数下看不出毛病,一旦算错往往给出“看起来合理”的数,所以单独成组。
 */
import { describe, it, expect } from "vitest";
import { Phi, PhiInv, expPhi } from "./norm";
import { gk, gkPrice, fwd, vanna, volga, impliedVol, strikeFromDelta, atmStrike, deltaIn, dnsKind, type CP, type DeltaConv, type GKInputs } from "./gk";
import { cashDigital, assetDigital, hitProbability, oneTouch, noTouch, doubleNoTouch } from "./digital";
import { knockIn, knockOut, barrierPrice, bgkAdjustedBarrier, discreteExact, discretePrice, nearBarrier, watched, type UpDown } from "./barrier";
import { calibrateSabr, sabrVol } from "./sabr";
import { smileStrikes } from "./smile";
import { preset } from "./strategy";

const near = (a: number, b: number, tol: number, what = "") => expect(Math.abs(a - b), `${what} ${a} vs ${b}`).toBeLessThan(tol);
const CPS: CP[] = ["call", "put"], UDS: UpDown[] = ["down", "up"];
const CONVS: DeltaConv[] = ["spot", "forward", "pa-spot", "pa-forward"];
const cny: GKInputs = { S: 7.2, K: 7.25, rd: 0.019, rf: 0.043, sigma: 0.055, T: 0.25 };
const jpy: GKInputs = { S: 155, K: 150, rd: 0.005, rf: 0.045, sigma: 0.11, T: 1 };

describe("正态函数的尾部", () => {
  it("Φ(−x) 与渐近展开的相对误差 < 1e-9(x = 12 到 37)", () => {
    for (const x of [12, 20, 30, 37]) {
      const i2 = 1 / (x * x), asym = (Math.exp(-0.5 * x * x) / (x * Math.sqrt(2 * Math.PI))) * (1 - i2 * (1 - 3 * i2 * (1 - 5 * i2 * (1 - 7 * i2 * (1 - 9 * i2)))));
      near(Phi(-x) / asym, 1, x === 12 ? 1e-7 : 1e-9, `x=${x}`);
    }
  });
  it("PhiInv 覆盖到 1e-300;两端给 ±∞,区间外给 NaN", () => {
    for (const p of [1e-300, 1e-100, 1e-20, 0.3, 0.5, 1 - 1e-12]) near(Phi(PhiInv(p)) / p, 1, 1e-12, `p=${p}`);
    expect(PhiInv(0)).toBe(-Infinity); expect(PhiInv(1)).toBe(Infinity);
    for (const p of [-0.1, 1.1, NaN]) expect(PhiInv(p)).toBeNaN();
  });
  it("expPhi 在 e^a 单独会上溢时仍给有限值", () => {
    expect(Math.exp(800)).toBe(Infinity);
    const v = expPhi(800, -40);                    // e^800·Φ(−40) = e^{800−800}·erfcx 部分
    near(v / ((1 / (40 * Math.sqrt(2 * Math.PI))) * (1 - 1 / 1600 + 3 / 1600 ** 2)), 1, 1e-7);
  });
});

describe("到期与零波动", () => {
  const g0 = (cp: CP, S: number, patch: Partial<GKInputs>) => gk(cp, { ...cny, S, ...patch });
  it("T=0:价格=内在值,delta 取 0 或 1,gamma/vega/theta 有限", () => {
    const itm = g0("call", 7.4, { T: 0 }), otm = g0("call", 7.0, { T: 0 });
    near(itm.price, 0.15, 1e-14); expect(itm.deltaSpot).toBe(1); expect(otm.price).toBe(0); expect(otm.deltaSpot).toBe(0);
    for (const g of [itm, otm]) for (const v of [g.gamma, g.vega, g.thetaDay, g.deltaPA, g.rhoD, g.rhoF]) expect(Number.isFinite(v)).toBe(true);
    expect(vanna({ ...cny, S: 7.4, T: 0 })).toBe(0); expect(volga({ ...cny, S: 7.4, T: 0 })).toBe(0);
  });
  it("T=0 与 T→0 连续:离行权价 1% 时,最后一秒的结果就是到期值", () => {
    const sec = 1 / (365 * 86400);
    for (const cp of CPS) for (const S of [cny.K * 0.99, cny.K * 1.01]) {
      const a = g0(cp, S, { T: sec }), b = g0(cp, S, { T: 0 });
      near(a.price, b.price, 1e-8); near(a.deltaSpot, b.deltaSpot, 1e-8); near(a.gamma, b.gamma, 1e-8);
    }
  });
  it("恰在行权价上到期:gamma 是尖峰(Infinity),delta 按 ½ 计", () => {
    const g = g0("call", 7.25, { T: 0 });
    expect(g.gamma).toBe(Infinity); expect(g.deltaSpot).toBe(0.5); expect(g.price).toBe(0);
  });
  it("σ=0:等于远期内在值的折现;数字期权变成确定性赔付", () => {
    for (const cp of CPS) {
      const F = fwd(cny.S, cny.rd, cny.rf, cny.T), intr = Math.max((cp === "call" ? 1 : -1) * (F - cny.K), 0);
      near(gkPrice(cp, { ...cny, sigma: 0 }), Math.exp(-cny.rd * cny.T) * intr, 1e-15);
      near(gkPrice(cp, { ...cny, sigma: 1e-7 }), gkPrice(cp, { ...cny, sigma: 0 }), 1e-12);
      near(cashDigital(cp, { ...cny, sigma: 0 }), cp === "put" ? Math.exp(-cny.rd * cny.T) : 0, 1e-15);
    }
  });
  it("障碍与触碰在 σ=0 时按确定路径判断:远期会不会走到 B", () => {
    const F = fwd(cny.S, cny.rd, cny.rf, 1);                        // 1 年远期贴水到 7.029
    const reach = { ...cny, sigma: 0, T: 1, B: 7.1, K: 7.5 }, miss = { ...reach, B: 6.9 };
    expect(F).toBeLessThan(7.1); expect(F).toBeGreaterThan(6.9);
    expect(hitProbability(7.2, 7.1, cny.rd, cny.rf, 0, 1)).toBe(1); expect(hitProbability(7.2, 6.9, cny.rd, cny.rf, 0, 1)).toBe(0);
    expect(knockOut("put", "down", reach)).toBe(0); near(knockIn("put", "down", reach), gkPrice("put", reach), 1e-15);
    near(knockOut("put", "down", miss), gkPrice("put", miss), 1e-15); expect(knockIn("put", "down", miss)).toBe(0);
    for (const c of [reach, miss]) for (const s of [1e-3]) near(knockOut("put", "down", { ...c, sigma: s }), knockOut("put", "down", c), 1e-6); // 与小 σ 连续
  });
});

describe("缺失输入必须报 NaN,不能给出像样的数", () => {
  it("任一市场参数为 NaN", () => {
    for (const k of ["S", "K", "rd", "rf", "sigma", "T"] as const) {
      const m = { ...cny, [k]: NaN };
      for (const cp of CPS) {
        const g = gk(cp, m);
        for (const [n, v] of Object.entries(g)) if (n !== "forward" || !["K", "sigma"].includes(k)) expect(v, `${k} → ${n}`).toBeNaN();
        expect(cashDigital(cp, m)).toBeNaN(); expect(assetDigital(cp, m)).toBeNaN(); expect(vanna(m)).toBeNaN(); expect(volga(m)).toBeNaN();
        for (const ud of UDS) for (const io of ["in", "out"] as const) {
          expect(barrierPrice(cp, ud, io, { ...m, B: ud === "down" ? 7 : 7.4 }), `${k} ${ud} ${io}`).toBeNaN();
        }
      }
      if (k !== "K") {
        expect(hitProbability(m.S, 7, m.rd, m.rf, m.sigma, m.T), k).toBeNaN();
        expect(oneTouch(m.S, 7, m.rd, m.rf, m.sigma, m.T, "hit"), k).toBeNaN();
        expect(doubleNoTouch(m.S, 7, 7.4, m.rd, m.rf, m.sigma, m.T), k).toBeNaN();
        for (const conv of CONVS) expect(strikeFromDelta("call", 0.25, m.S, m.rd, m.rf, m.sigma, m.T, conv), `${k} ${conv}`).toBeNaN();
      }
    }
    expect(knockOut("call", "down", { ...cny, B: NaN })).toBeNaN();
    expect(impliedVol("call", NaN, 7.2, 7.25, 0.019, 0.043, 0.25)).toBeNaN();
    expect(impliedVol("call", 0.05, 7.2, 7.25, 0.019, 0.043, 0)).toBeNaN();
  });
});

describe("深度实值与虚值", () => {
  it("虚值价格非负、对 K 单调,直到下溢为 0", () => {
    let last = Infinity;
    for (let k = 1; k < 3; k += 0.05) {
      const p = gkPrice("call", { ...cny, K: cny.S * k });
      expect(p).toBeGreaterThanOrEqual(0); expect(p).toBeLessThanOrEqual(last); last = p;
    }
    expect(last).toBe(0);
  });
  it("隐含波动率:虚值端 5% 到 600% 往返;实值端由平价换到虚值侧,不丢精度", () => {
    for (const sigma of [0.05, 0.2, 1, 3, 6]) for (const m of [{ ...jpy, sigma }, { ...cny, sigma }]) {
      for (const [cp, K] of [["call", m.S * (1 + sigma)], ["put", m.S / (1 + sigma)]] as const) {
        near(impliedVol(cp, gkPrice(cp, { ...m, K }), m.S, K, m.rd, m.rf, m.T) / sigma, 1, 1e-9, `σ=${sigma} ${cp}`);
      }
      const K = m.S * 0.9, itm = gkPrice("call", { ...m, K });
      near(impliedVol("call", itm, m.S, K, m.rd, m.rf, m.T) / sigma, 1, 1e-6, `ITM σ=${sigma}`);
    }
  });
  it("价格恰为内在值 → 0;低于内在值或达到上界 → NaN", () => {
    const m = { ...cny, K: 6.5 }, intr = m.S * Math.exp(-m.rf * m.T) - m.K * Math.exp(-m.rd * m.T);
    expect(impliedVol("call", intr, m.S, m.K, m.rd, m.rf, m.T)).toBe(0);
    expect(impliedVol("call", intr - 1e-6, m.S, m.K, m.rd, m.rf, m.T)).toBeNaN();
    expect(impliedVol("put", m.K * Math.exp(-m.rd * m.T), m.S, m.K, m.rd, m.rf, m.T)).toBeNaN();
  });
});

describe("premium-adjusted delta(权利金付外币)", () => {
  it("四种约定往返:strikeFromDelta 与 deltaIn 互逆", () => {
    for (const m of [cny, jpy, { ...jpy, sigma: 0.35, T: 3 }]) for (const conv of CONVS) for (const cp of CPS) for (const d of [0.05, 0.1, 0.25, 0.4]) {
      const K = strikeFromDelta(cp, d, m.S, m.rd, m.rf, m.sigma, m.T, conv);
      if (Number.isNaN(K)) continue;                                  // 高 vol 长期限的 PA call 可能够不到
      near(Math.abs(deltaIn(conv, gk(cp, { ...m, K }))), d, 1e-12, `${conv} ${cp} ${d}`);
    }
  });
  it("PA call 取峰值右支:解出的 K 处 delta 随 K 下降", () => {
    for (const m of [cny, jpy, { ...jpy, sigma: 0.3 }]) for (const conv of ["pa-spot", "pa-forward"] as const) {
      const K = strikeFromDelta("call", 0.25, m.S, m.rd, m.rf, m.sigma, m.T, conv);
      const at = (k: number) => deltaIn(conv, gk("call", { ...m, K: k }));
      expect(at(K * 1.001)).toBeLessThan(at(K)); expect(at(K * 0.999)).toBeGreaterThan(at(K));
    }
  });
  it("PA call 的 delta 有上限:超过即无解;PA put 的 |delta| 可以大于 1", () => {
    let peak = 0;
    for (let k = 0.3; k < 1.5; k += 0.0005) peak = Math.max(peak, gk("call", { ...jpy, K: jpy.S * k }).deltaPAFwd);
    expect(peak).toBeLessThan(1);
    expect(strikeFromDelta("call", peak + 1e-4, jpy.S, jpy.rd, jpy.rf, jpy.sigma, jpy.T, "pa-forward")).toBeNaN();
    expect(strikeFromDelta("call", peak - 1e-4, jpy.S, jpy.rd, jpy.rf, jpy.sigma, jpy.T, "pa-forward")).toBeGreaterThan(0);
    const K = strikeFromDelta("put", 1.2, jpy.S, jpy.rd, jpy.rf, jpy.sigma, jpy.T, "pa-forward");
    near(-gk("put", { ...jpy, K }).deltaPAFwd, 1.2, 1e-12);
  });
  it("同一个 25Δ,PA 行权价低于非 PA(call、put 都是),spot 与 forward 约定也各不相同", () => {
    for (const cp of CPS) {
      const K = Object.fromEntries(CONVS.map((c) => [c, strikeFromDelta(cp, 0.25, jpy.S, jpy.rd, jpy.rf, jpy.sigma, jpy.T, c)])) as Record<DeltaConv, number>;
      expect(K["pa-spot"]).toBeLessThan(K.spot); expect(K["pa-forward"]).toBeLessThan(K.forward);
      expect(new Set(Object.values(K)).size).toBe(4);
    }
  });
  it("零 delta 跨式的行权价跟着约定走:微笑与预设都用同一口径", () => {
    for (const conv of CONVS) {
      const K = atmStrike(dnsKind(conv), jpy.S, jpy.rd, jpy.rf, jpy.sigma, jpy.T);
      near(deltaIn(conv, gk("call", { ...jpy, K })) + deltaIn(conv, gk("put", { ...jpy, K })), 0, 1e-14, conv);
      const atm = smileStrikes({ atm: jpy.sigma, rr25: -0.01, bf25: 0.003 }, jpy.S, jpy.rd, jpy.rf, jpy.T, conv).find((r) => r.label === "ATM")!;
      expect(atm.strike).toBe(K);
      expect(preset("straddle", jpy, jpy.sigma, conv)[0].K).toBe(K);
    }
  });
  it("不可达与非法 delta → NaN", () => {
    for (const conv of CONVS) for (const d of [0, -0.25, NaN]) expect(strikeFromDelta("call", d, 7.2, 0.019, 0.043, 0.055, 0.25, conv)).toBeNaN();
    expect(strikeFromDelta("call", 0.999, 7.2, 0.019, 0.043, 0.055, 0.25, "spot")).toBeNaN(); // 即期 delta 上限是 e^{−rf·T}
    expect(strikeFromDelta("call", 0.25, 7.2, 0.019, 0.043, 0, 0.25, "spot")).toBeNaN();
  });
});

describe("负利率", () => {
  const chf = { S: 0.95, rd: -0.0075, rf: 0.02, sigma: 0.08, T: 1 }, both = { S: 1.1, rd: -0.005, rf: -0.006, sigma: 0.07, T: 2 };
  it("平价、in–out、触碰互补照常成立", () => {
    for (const m of [chf, both]) for (const cp of CPS) for (const [ud, x] of [["down", 0.93], ["up", 1.07]] as const) {
      const c = { ...m, K: m.S * 1.01, B: m.S * x };
      near(knockIn(cp, ud, c) + knockOut(cp, ud, c), gkPrice(cp, c), 1e-14);
      near(oneTouch(m.S, c.B, m.rd, m.rf, m.sigma, m.T) + noTouch(m.S, c.B, m.rd, m.rf, m.sigma, m.T), Math.exp(-m.rd * m.T), 1e-14);
    }
  });
  it("触碰即付与到期付的大小关系随 rd 的符号翻转", () => {
    const ot = (rd: number, t: "hit" | "expiry") => oneTouch(1, 0.95, rd, 0.01, 0.1, 1, t);
    expect(ot(0.03, "hit")).toBeGreaterThan(ot(0.03, "expiry"));
    expect(ot(-0.03, "hit")).toBeLessThan(ot(-0.03, "expiry"));
    near(ot(0, "hit"), ot(0, "expiry"), 1e-14);
  });
  it("两国利率都为负时闭式解要开负数的方:积分支路与闭式支路在交界处连续", () => {
    // rd = rf = r 时判别式 ν² + 2rσ² = σ²(σ²/4 + 2r),在 r = −σ²/8 变号
    const sigma = 0.1, r0 = -sigma * sigma / 8, at = (r: number) => oneTouch(1, 0.95, r, r, sigma, 1, "hit");
    near(at(r0 - 1e-10), at(r0 + 1e-10), 1e-9);
    expect(at(r0 * 4)).toBeGreaterThan(at(r0)); // 利率越负,越晚收到的钱越值钱
    expect(at(r0 * 4)).toBeLessThan(oneTouch(1, 0.95, r0 * 4, r0 * 4, sigma, 1, "expiry"));
  });
});

describe("障碍与触碰的极限", () => {
  it("低波动高息差:镜像项 e^{2νa/σ²} 上溢时价格仍在 [0, 香草] 内", () => {
    for (const sigma of [0.002, 0.005, 0.01, 0.02]) for (const cp of CPS) for (const [ud, x] of [["down", 0.98], ["up", 1.02]] as const) {
      const c = { S: 7.2, K: 7.2, B: 7.2 * x, rd: 0.12, rf: 0.02, sigma, T: 1 }, v = gkPrice(cp, c);
      for (const p of [knockOut(cp, ud, c), knockIn(cp, ud, c)]) { expect(p).toBeGreaterThanOrEqual(0); expect(p).toBeLessThanOrEqual(v * (1 + 1e-12) + 1e-15); }
      const ph = hitProbability(c.S, c.B, c.rd, c.rf, sigma, 1);
      expect(ph).toBeGreaterThanOrEqual(0); expect(ph).toBeLessThanOrEqual(1);
    }
  });
  it("K 恰等于 B:两套公式在交界处接得上", () => {
    for (const cp of CPS) for (const [ud, B] of [["down", 7.0], ["up", 7.4]] as const) {
      const at = (K: number) => knockOut(cp, ud, { ...cny, K, B });
      near(at(B * (1 - 1e-9)), at(B * (1 + 1e-9)), 1e-7, `${ud} ${cp}`);
    }
  });
  it("反向敲出(障碍在实值一侧)行权价越过障碍后一文不值", () => {
    expect(knockOut("call", "up", { ...cny, K: 7.5, B: 7.4 })).toBe(0);
    expect(knockOut("put", "down", { ...cny, K: 6.9, B: 7.0 })).toBe(0);
  });
  it("返还金:敲出的 rebate 等于触碰即付,敲入的 rebate 等于 no-touch;已触碰的敲出只剩 rebate", () => {
    const c = { ...cny, B: 7.0 };
    near(knockOut("call", "down", { ...c, rebate: 0.02 }) - knockOut("call", "down", c), 0.02 * oneTouch(7.2, 7, c.rd, c.rf, c.sigma, c.T, "hit"), 1e-15);
    near(knockIn("call", "down", { ...c, rebate: 0.02 }) - knockIn("call", "down", c), 0.02 * noTouch(7.2, 7, c.rd, c.rf, c.sigma, c.T), 1e-15);
    expect(knockOut("call", "down", { ...c, S: 6.9, rebate: 0.02 })).toBe(0.02);
  });
  it("无漂移时首达概率退化为教科书的 2Φ(−|a|/σ√T)", () => {
    const sigma = 0.1, T = 0.5, rd = 0.02, rf = rd - sigma * sigma / 2;
    for (const H of [0.9, 0.97, 1.05]) near(hitProbability(1, H, rd, rf, sigma, T), 2 * Phi(-Math.abs(Math.log(H)) / (sigma * Math.sqrt(T))), 1e-15);
  });
  it("DNT:不超过任一单边 NT;一侧远去时等于另一侧 NT;出界为 0;区间越宽越贵", () => {
    const { S, rd, rf, sigma, T } = cny, dnt = (L: number, U: number) => doubleNoTouch(S, L, U, rd, rf, sigma, T);
    const nt = (H: number) => noTouch(S, H, rd, rf, sigma, T);
    expect(dnt(7, 7.4)).toBeLessThan(Math.min(nt(7), nt(7.4)));
    near(dnt(7, 20), nt(7), 1e-14); near(dnt(1, 7.4), nt(7.4), 1e-14); near(dnt(1, 20), Math.exp(-rd * T), 1e-14);
    expect(dnt(7.2, 7.4)).toBe(0); expect(dnt(7.3, 7.4)).toBe(0);
    expect(dnt(6.95, 7.45)).toBeGreaterThan(dnt(7, 7.4));
  });
  it("DNT:区间比波动窄得多时,与正弦级数一致;窄到守不住就是 0,不用加几百万项", () => {
    const sine = (l: number, u: number, nu: number, s: number, T: number) => { // 特征函数展开,和引擎的镜像级数是两条路
      const Z = u - l, g = nu / (s * s); let p = 0;
      for (let n = 1; n <= 60; n++) { const w = (n * Math.PI) / Z; p += Math.sin(-w * l) * Math.exp(-0.5 * (w * s) ** 2 * T) * ((w * (Math.exp(g * l) - (-1) ** n * Math.exp(g * u))) / (g * g + w * w)); }
      return (2 / Z) * Math.exp((-nu * nu * T) / (2 * s * s)) * p;
    };
    for (const ratio of [0.5, 1, 2, 4, 8, 12, 13]) for (const [rd, rf] of [[0.02, 0.02], [0.3, 0.02], [0.01, 0.15]]) {
      const s = 0.1, T = 1, Z = (s * Math.sqrt(T)) / ratio, l = -0.4 * Z, u = 0.6 * Z;
      near(doubleNoTouch(1, Math.exp(l), Math.exp(u), rd, rf, s, T), Math.exp(-rd * T) * sine(l, u, rd - rf - 0.5 * s * s, s, T), 1e-13);
    }
    const t0 = performance.now(); expect([1, 5, 1e4].map((s) => doubleNoTouch(1, 0.999, 1.001, 0.02, 0.04, s, 1))).toEqual([0, 0, 0]); expect(performance.now() - t0).toBeLessThan(200);
  });
  it("BGK:观察越密越接近连续监控;观察越疏敲出越贵", () => {
    const c = { ...cny, B: 7.05 }, ko = (m?: number) => barrierPrice("call", "down", "out", c, m);
    let last = Infinity;
    for (const m of [5, 20, 63, 250, 5000]) { const p = ko(m); expect(p).toBeLessThan(last); expect(p).toBeGreaterThan(ko()); last = p; }
    near(ko(1e12), ko(), 1e-6);
    near(bgkAdjustedBarrier(7.05, 7.2, 0.055, 0.25, 63), 7.05 * Math.exp(-0.5825971579390106 * 0.055 * Math.sqrt(0.25 / 63)), 1e-14);
    expect(bgkAdjustedBarrier(7.05, 7.0, 0.055, 0.25, 63, "down")).toBeLessThan(7.05); // 现价已经越过向下障碍,方向仍按下障碍移
  });
  it("离散监控:敲入加敲出等于香草;观察不超过 64 次走逐次积分", () => {
    const c = { ...cny, B: 7.05 };
    expect(discreteExact(c.rd, c.rf, c.sigma, c.T, 63)).toBe(true); expect(discreteExact(c.rd, c.rf, c.sigma, c.T, 80)).toBe(false);
    for (const cp of CPS) for (const ud of UDS) {
      const B = ud === "down" ? 7.05 : 7.35, x = { ...c, B };
      near(discretePrice(cp, ud, "in", x, 12) + discretePrice(cp, ud, "out", x, 12), gkPrice(cp, x), 1e-12);
    }
    near(nearBarrier(0), Math.SQRT1_2, 1e-12); near(nearBarrier(12), 12 + 0.5825971579390106, 1e-12);
    const past = watched("call", "down", { ...c, S: 7.04 }, 12); expect(past.out).toBeGreaterThan(0); expect(past.before).toBeGreaterThan(0);
    // 80 次观察改走 BGK;独立逐次积分的敲出价是 4.81026878145
    near(barrierPrice("call", "down", "out", { S: 100, K: 100, B: 95, rd: 0.1, rf: 0, sigma: 0.3, T: 0.2 }, 80), 4.81026878145, 3e-4);
  });
});

describe("SABR 校准的边界", () => {
  const F = 7.157, T = 0.25;
  const cal = (rr: number, bf: number, atm = 0.055) => {
    const rows = smileStrikes({ atm, rr25: rr, bf25: bf }, 7.2, 0.019, 0.043, T);
    const [c, a, p] = ["25ΔC", "ATM", "25ΔP"].map((l) => rows.find((r) => r.label === l)!);
    return { rows: [c, a, p], r: calibrateSabr({ F, T, Katm: a.strike, sigAtm: a.sigma, Kp: p.strike, sigP: p.sigma, Kc: c.strike, sigC: c.sigma }) };
  };
  it("可表达的报价:三个锚点(含 DNS 处的 ATM)都精确复现", () => {
    for (const [rr, bf] of [[0.008, 0.003], [-0.02, 0.004], [0, 0.002], [0.03, 0.006]]) {
      const { rows, r } = cal(rr, bf);
      expect(r.exact, `rr=${rr} bf=${bf}`).toBe(true);
      for (const x of rows) near(sabrVol(F, x.strike, T, r.params), x.sigma, 1e-10, x.label);
    }
  });
  it("SABR 表达不了的形状(BF 为负)如实标记 exact=false,而不是假装拟合成功", () => {
    const { r } = cal(0.002, -0.004);
    expect(r.exact).toBe(false); expect(r.rmse).toBeGreaterThan(1e-5);
  });
});
