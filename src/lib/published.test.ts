/** 公开文献原值:教材、论文、QuantLib 测试集里印出来的数,出处写在 published.fixture.json 每组的 source。
 *  没收的行:一开始就已触碰的 14 个(引擎按现价与障碍的相对位置判断方向,没有这个状态)、美式行权、两资产、
 *  波动率期限结构。reference.test.ts 用另一套自写算法对拍到双精度;这里防的是“两套都是自己写的,可能错成一样”。
 */
import { describe, it, expect } from "vitest";
import fx from "./published.fixture.json";
import { atmStrike, gk, gkPrice, strikeFromDelta, deltaIn, type CP, type DeltaConv, type GKInputs } from "./gk";
import { cashDigital, assetDigital, oneTouch, noTouch, doubleNoTouch, type PayTiming } from "./digital";
import { barrierPrice, bgkAdjustedBarrier, type InOut, type UpDown } from "./barrier";
import { sabrVol } from "./sabr";
import { vannaVolga } from "./vannavolga";
import { Phi } from "./norm";

type Cell = string | number | null;
type Row = Record<string, number> & { cp: CP; name: string; kind: string; ud: UpDown; io: InOut; product: string; side: string; pay: string; timing: string; conv: DeltaConv; table: string; pair: string };
const rowsOf = (g: { cols: string[]; rows: Cell[][] }) => g.rows.map((r) => Object.fromEntries(g.cols.map((c, i) => [c, r[i]])) as unknown as Row);
const mkt = (r: Row): GKInputs => ({ S: r.S, K: r.K, rd: r.rd, rf: r.rf, sigma: r.vol, T: r.T });
/** 收集所有超差的行再断言,一次看全 */
const check = (rows: Row[], f: (r: Row) => { got: number; ref: number; tol: number }[]) => {
  const bad = rows.flatMap((r, i) => f(r).filter((x) => !(Math.abs(x.got - x.ref) <= x.tol)).map((x) => `第 ${i + 1} 行 got ${x.got} ref ${x.ref} tol ${x.tol} ${JSON.stringify(r)}`));
  expect(bad).toEqual([]);
};

describe("香草", () => {
  it("Haug 表格的 43 个价格", () => check(rowsOf(fx.vanilla), (r) => [{ got: gkPrice(r.cp, mkt(r)), ref: r.value, tol: r.tol }]));
  it("Haug 的 11 个希腊字母(vega/rho 按 1.00、theta 按年)", () => check(rowsOf(fx.greeks), (r) => {
    const g = gk(r.cp, mkt(r));
    const got: Record<string, number> = {
      delta: g.deltaSpot, elasticity: (g.deltaSpot * r.S) / g.price, gamma: g.gamma, vega: g.vegaPct * 100,
      theta: g.thetaDay * 365, theta_per_day: g.thetaDay, rho: g.rhoD, dividend_rho: g.rhoF,
    };
    return [{ got: got[r.name], ref: r.value, tol: r.tol }];
  }));
  it("正态分布尾部到 x = −37.5(GSL 28 位、SciPy 等)", () => check(rowsOf(fx.phi), (r) => [{ got: Phi(r.x) / r.value, ref: 1, tol: r.relTol + 2.3e-16 * r.x * r.x }]));
});

describe("障碍", () => {
  const price = (r: Row, m?: number, B = r.B) => barrierPrice(r.cp, r.ud, r.io, { S: r.S, K: r.K, B, rebate: r.rebate ?? 0, rd: r.rd, rf: r.rf, sigma: r.vol, T: r.T }, m);
  it("Haug、El Babsiri–Noel、Beaglehole 共 83 个(含返还金)", () => check(rowsOf(fx.barrier), (r) => [{ got: price(r), ref: r.value, tol: r.tol }]));
  it("QuantLib 的 29 个低波动与零波动高精度值", () => check(rowsOf(fx.barrierLowVol), (r) => [{ got: price(r), ref: r.value, tol: r.tol * Math.max(1, r.value) }]));
  it("BGK 论文四张表:连续价、障碍外移之后的价都对上印刷值", () => check(rowsOf(fx.bgk), (r) => [
    { got: price(r), ref: r.continuous, tol: 5.1e-4 }, { got: price(r, undefined, bgkAdjustedBarrier(r.B, r.S, r.vol, r.T, r.m)), ref: r.corrected, tol: 5.1e-4 },
  ]));
  it("同一篇论文印的准确值:表 2.6 的 9 个反向敲出对到末位(只移障碍差 0.011 到 0.037),其余在 1 个观察间隔以外差不到 0.2%", () => {
    const rows = rowsOf(fx.bgk), up = rows.filter((r) => r.table === "2.6"), far = rows.filter((r) => r.table !== "2.6" && Math.abs(Math.log(r.B / r.S)) > r.vol * Math.sqrt(r.T / r.m));
    expect([up.length, far.length]).toEqual([9, 44]);
    check(up, (r) => [{ got: price(r, r.m), ref: r.true, tol: 6e-4 }]);
    for (const r of up) expect(r.corrected - r.true).toBeGreaterThan(0.01);
    check(far, (r) => [{ got: price(r, r.m), ref: r.true, tol: 0.002 * r.true }]);
  });
});

describe("数字、触碰、双边", () => {
  it("Haug 的现金与资产数字", () => check(rowsOf(fx.digital), (r) => [
    { got: r.kind === "cash" ? r.cash * cashDigital(r.cp, mkt(r)) : assetDigital(r.cp, mkt(r)), ref: r.value, tol: r.tol }]));
  it("27 个 one-touch / no-touch:到期付与触碰即付,付本币与付外币", () => check(rowsOf(fx.touch), (r) => {
    const for_ = r.pay === "asset", t: PayTiming = r.timing === "at_hit" ? "hit" : "expiry";
    const got = r.product === "one_touch" ? oneTouch(r.S, r.B, r.rd, r.rf, r.vol, r.T, t, for_ ? "for" : "dom") : noTouch(r.S, r.B, r.rd, r.rf, r.vol, r.T, for_ ? "for" : "dom");
    return [{ got: got * (for_ ? 1 : r.cash), ref: r.value, tol: r.tol }];
  }));
  it("36 个 double-no-touch / double-one-touch", () => check(rowsOf(fx.doubleTouch), (r) => {
    const dnt = doubleNoTouch(r.S, r.L, r.U, r.rd, r.rf, r.vol, r.T);
    return [{ got: r.cash * (r.product === "double_no_touch" ? dnt : Math.exp(-r.rd * r.T) - dnt), ref: r.value, tol: r.tol }];
  }));
});

describe("vanna-volga", () => {
  /** 三只对冲香草:25Δ 看跌、零 delta 跨式、25Δ 看涨;行权价按各自的波动率反解 */
  const hedges = (m: { S: number; rd: number; rf: number; T: number }, conv: DeltaConv, p: number, a: number, c: number) => {
    const at = (cp: CP, v: number) => strikeFromDelta(cp, 0.25, m.S, m.rd, m.rf, v, m.T, conv);
    return [{ label: "25ΔP", strike: at("put", p), sigma: p }, { label: "ATM", strike: atmStrike("dns", m.S, m.rd, m.rf, a, m.T), sigma: a }, { label: "25ΔC", strike: at("call", c), sigma: c }];
  };
  it("QuantLib 的 60 个普通敲出、敲入", () => check(rowsOf(fx.vannaVolga), (r) => [
    { got: vannaVolga({ ...mkt(r), sigma: r.volA, smile: { rows: hedges(mkt(r), "forward", r.volP, r.volA, r.volC), vol: () => r.volK } }).barrier(r.cp, r.ud, r.io, { K: r.K, B: r.B }).price, ref: r.value, tol: r.tol }]));
  it("Bisesti–Castagna–Mercurio 的 EURUSD 算例:理论价和三只对冲香草的名义(1 亿一张)", () => check(rowsOf(fx.vvHedge), (r) => {
    const { T } = r, m = { S: r.S, rd: -Math.log(r.dfd) / T, rf: -Math.log(r.dff) / T, T }, k = { K: r.K, B: r.B }, c = r.atm + r.bf + r.rr / 2, rows = hedges(m, "spot", c - r.rr, r.atm, c);
    const vv = vannaVolga({ ...m, sigma: r.atm, smile: { rows, vol: () => r.atm } }), q = vv.barrierHedge(r.cp, r.ud, "out", k);
    const cost = q.reduce((a, l) => a + l.qty * (gkPrice(l.cp, { ...m, K: l.K, sigma: l.sigma }) - gkPrice(l.cp, { ...m, K: l.K, sigma: r.atm })), 0), { flat, weight } = vv.barrier(r.cp, r.ud, "out", k);
    return [
      { got: flat, ref: r.bs, tol: 5.1e-5 }, { got: cost * weight, ref: r.adj, tol: 1.1e-4 }, // 原文没印权重,只说通常用存活概率
      ...[r.hedgeP, r.hedgeA, r.hedgeC].map((ref, i) => ({ got: q[i].qty * 1e8, ref, tol: 0.005 * Math.abs(ref) })), // 年化期限没印,按 0.5 和 0.25 年能对到千分之五
    ];
  }));
});

describe("微笑", () => {
  it("SABR(Hagan 对数正态展开):QuantLib 31 个、pysabr 19 个", () => check(rowsOf(fx.sabr), (r) => [
    { got: sabrVol(r.F, r.K, r.T, { alpha: r.alpha, beta: r.beta, rho: r.rho, nu: r.nu }), ref: r.vol, tol: Math.max(r.tol, 1e-12) }]));
  it("四种 delta 约定:行权价 ⇄ delta", () => check(rowsOf(fx.fxDelta), (r) => {
    const m: GKInputs = { S: r.S, K: r.K, rd: -Math.log(r.dfd), rf: -Math.log(r.dff), sigma: r.v, T: 1 };
    return [
      { got: deltaIn(r.conv, gk(r.cp, m)), ref: r.delta, tol: r.tolDelta },
      { got: strikeFromDelta(r.cp, Math.abs(r.delta), m.S, m.rd, m.rf, m.sigma, 1, r.conv), ref: r.K, tol: r.tolK },
    ];
  }));
  it("Reiswich–Wystup、Bossens:25Δ 行权价", () => check(rowsOf(fx.strike25), (r) => [
    { got: strikeFromDelta(r.cp, 0.25, r.S, r.rd, r.rf, r.vol, r.T, r.conv), ref: r.K, tol: r.tol }]));
  it("Reiswich–Wystup:市场宽跨的总价值(七位有效数字)", () => check(rowsOf(fx.strangle), (r) => {
    const sigma = r.atm + r.msQuoted;
    const leg = (cp: CP) => gkPrice(cp, { S: r.S, K: strikeFromDelta(cp, 0.25, r.S, r.rd, r.rf, sigma, r.T, r.conv), rd: r.rd, rf: r.rf, sigma, T: r.T });
    return [{ got: leg("call") + leg("put"), ref: r.value, tol: r.tol }];
  }));
});
