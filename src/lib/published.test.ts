/** 公开文献原值:教材、论文、QuantLib 测试集里印出来的数,出处写在 published.fixture.json 每组的 source。
 *  没收的行:一开始就已触碰的 14 个(引擎按现价与障碍的相对位置判断方向,没有这个状态)、美式行权、两资产、
 *  波动率期限结构。reference.test.ts 用另一套自写算法对拍到双精度;这里防的是“两套都是自己写的,可能错成一样”。
 */
import { describe, it, expect } from "vitest";
import fx from "./published.fixture.json";
import { gk, gkPrice, strikeFromDelta, deltaIn, type CP, type DeltaConv, type GKInputs } from "./gk";
import { cashDigital, assetDigital, oneTouch, noTouch, doubleNoTouch, type PayTiming } from "./digital";
import { barrierPrice, type InOut, type UpDown } from "./barrier";
import { sabrVol } from "./sabr";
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
  const price = (r: Row, m?: number) => barrierPrice(r.cp, r.ud, r.io, { S: r.S, K: r.K, B: r.B, rebate: r.rebate ?? 0, rd: r.rd, rf: r.rf, sigma: r.vol, T: r.T }, m);
  it("Haug、El Babsiri–Noel、Beaglehole 共 83 个(含返还金)", () => check(rowsOf(fx.barrier), (r) => [{ got: price(r), ref: r.value, tol: r.tol }]));
  it("QuantLib 的 29 个低波动与零波动高精度值", () => check(rowsOf(fx.barrierLowVol), (r) => [{ got: price(r), ref: r.value, tol: r.tol * Math.max(1, r.value) }]));
  it("BGK 论文四张表:连续价、修正价都对上印刷值", () => check(rowsOf(fx.bgk), (r) => [
    { got: price(r), ref: r.continuous, tol: 5.1e-4 }, { got: price(r, r.m), ref: r.corrected, tol: 5.1e-4 },
  ]));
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
