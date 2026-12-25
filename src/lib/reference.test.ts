/** 参考值测试:与 scripts/reference/generate.py(mpmath,另一条数学路径)逐项对拍。
 *  不变量测试管“公式之间自洽”,这里管“数本身对”。容差按价格量级取双精度水平。
 */
import { describe, it, expect } from "vitest";
import fx from "./reference.fixture.json";
import { fwd, gk, vanna, volga, impliedVol, strikeFromDelta, type CP, type DeltaConv, type GKInputs } from "./gk";
import { cashDigital, assetDigital, smileDigital, oneTouch, noTouch, doubleNoTouch } from "./digital";
import { knockIn, knockOut, barrierPrice, bgkAdjustedBarrier, discretePrice, watched, type InOut, type UpDown } from "./barrier";
import { sabrVol } from "./sabr";

const close = (got: number, ref: number, scale: number, what: string, tol = 1e-12) =>
  expect(Math.abs(got - ref) / scale, `${what}: got ${got}, ref ${ref}`).toBeLessThan(tol);

describe("香草与数字:mpmath 40 位对拍", () => {
  it.each(fx.vanilla.map((r) => [`${r.name} ${r.cp}`, r] as const))("%s", (_, { cp, mkt, ref }) => {
    const m: GKInputs = mkt, g = gk(cp as CP, m), all = { ...g, vanna: vanna(m), volga: volga(m) };
    for (const [k, v] of Object.entries(ref)) close(all[k as keyof typeof ref], v, Math.max(Math.abs(v), m.S), k);
  });
  it("现金数字、资产数字", () => {
    for (const { name, cp, mkt, cash, asset } of fx.digital) {
      close(cashDigital(cp as CP, mkt), cash, 1, `${name} ${cp} cash`);
      close(assetDigital(cp as CP, mkt), asset, mkt.S, `${name} ${cp} asset`);
    }
  });
  it("微笑上的数字:看涨价格对行权价求导", () => {
    for (const { name, S, K, rd, rf, T, alpha, rho, nu, ref } of fx.smileDigital) {
      const vol = (k: number) => sabrVol(fwd(S, rd, rf, T), k, T, { alpha, beta: 1, rho, nu }), f = (cp: CP, c: "dom" | "for") => smileDigital(cp, { S, K, rd, rf, T }, vol, c);
      close(f("call", "dom"), ref.callDom, 1, `${name} K=${K} call dom`, 1e-8);
      close(f("put", "dom"), ref.putDom, 1, `${name} K=${K} put dom`, 1e-8);
      close(f("call", "for"), ref.callFor, S, `${name} K=${K} call for`, 1e-8);
      close(f("put", "for"), ref.putFor, S, `${name} K=${K} put for`, 1e-8);
    }
  });
  it("隐含波动率反推:虚值一侧精确到 1e-9", () => {
    for (const { name, cp, mkt: m, ref } of fx.vanilla) {
      if (Math.abs(ref.deltaFwd) < 0.5 && ref.price > 1e-12 * m.S) close(impliedVol(cp as CP, ref.price, m.S, m.K, m.rd, m.rf, m.T), m.sigma, 1, `${name} ${cp}`, 1e-9);
    }
  });
});

describe("触碰:首达时间密度积分对拍", () => {
  it("one-touch 的 到期付/触碰即付 × 本币/外币,no-touch 的 本币/外币", () => {
    for (const { name, H, mkt: { S, rd, rf, sigma, T }, ref } of fx.touch) {
      const w = `${name} H=${H}`;
      close(oneTouch(S, H, rd, rf, sigma, T), ref.otExpDom, 1, `${w} otExpDom`);
      close(oneTouch(S, H, rd, rf, sigma, T, "expiry", "for"), ref.otExpFor, S, `${w} otExpFor`);
      close(oneTouch(S, H, rd, rf, sigma, T, "hit"), ref.otHitDom, 1, `${w} otHitDom`);
      close(oneTouch(S, H, rd, rf, sigma, T, "hit", "for"), ref.otHitFor, S, `${w} otHitFor`);
      close(noTouch(S, H, rd, rf, sigma, T), ref.ntDom, 1, `${w} ntDom`);
      close(noTouch(S, H, rd, rf, sigma, T, "for"), ref.ntFor, S, `${w} ntFor`);
    }
  });
  it("double-no-touch:特征函数展开(参考)= 镜像级数(引擎)", () => {
    for (const { name, L, U, mkt: { S, rd, rf, sigma, T }, ref } of fx.dnt) close(doubleNoTouch(S, L, U, rd, rf, sigma, T), ref, 1, name);
  });
});

describe("障碍:带吸收边界的密度积分对拍", () => {
  it("8 种敲入敲出 × 10 组市场(含返还金)", () => {
    for (const r of fx.barrier) {
      const cp = r.cp as CP, ud = r.ud as UpDown, c = { ...r.mkt, B: r.B }, S = c.S, w = `${r.name} ${ud} ${cp}`;
      close(knockOut(cp, ud, c), r.ko, S, `${w} KO`);
      close(knockIn(cp, ud, c), r.ki, S, `${w} KI`);
      close(knockOut(cp, ud, { ...c, rebate: 1 }) - knockOut(cp, ud, c), r.koRebate1, S, `${w} KO rebate`);
      close(knockIn(cp, ud, { ...c, rebate: 1 }) - knockIn(cp, ud, c), r.kiRebate1, S, `${w} KI rebate`);
    }
  });
  it("离散监控 vs 逐次积分:四种方向、行权价在障碍内外、从只看一次到每周看", () => {
    /** 障碍离现价 1 个观察间隔以外的允许误差:[敲出价(现价的 bp), 不触碰与触碰即付(赔付的 %)];近于 1 个间隔的页面有提示 */
    const tol: Record<number, [number, number]> = { 1: [1e-8, 1e-10], 2: [3.5, 0.3], 3: [2, 0.16], 6: [2, 0.12], 13: [2, 0.06], 52: [0.1, 0.005] };
    const worst = { now: 0, shift: 0 }, seen = new Set<string>();
    for (const [name, cp, ud, obs, K, B, ko, stay, hit] of fx.watched as unknown as [string, CP, UpDown, number, number, number, number, number, number][]) {
      const m = { ...fx.vanilla.find((r) => r.name === name)!.mkt, K, B }, x = watched(cp, ud, m, obs), what = `${name} ${cp} ${ud} 看 ${obs} 次 K${K} B${B}`;
      const near = obs > 1 && Math.abs(Math.log(B / m.S)) < m.sigma * Math.sqrt(m.T / obs), [bp, pct] = near ? [30, 1.2] : tol[obs], err = (Math.abs(x.out - ko) / m.S) * 1e4;
      expect(err, `${what} 敲出`).toBeLessThan(bp); expect(Math.abs(x.stay - stay) * 100, `${what} 不触碰`).toBeLessThan(pct); expect(Math.abs(x.hit - hit) * 100, `${what} 触碰即付`).toBeLessThan(pct);
      const back = (io: InOut, S = m.S) => barrierPrice(cp, ud, io, { ...m, S, rebate: 1 }, obs) - barrierPrice(cp, ud, io, { ...m, S }, obs); // 返还金:敲出时付在碰到那天,敲入时付在到期仍没碰到
      expect(Math.abs(back("out") - hit) * 100, `${what} 敲出返还金`).toBeLessThan(pct); expect(Math.abs(back("in") - stay) * 100, `${what} 敲入返还金`).toBeLessThan(pct);
      if (obs > 1) expect(discretePrice(cp, ud, "out", { ...m, S: B * (ud === "down" ? 0.5 : 2), rebate: 0.3 }, obs), `${what} 现价早已越过障碍`).toBe(0.3);
      if (near) continue;
      seen.add(`${cp} ${ud} ${ko > 1e-12} ${K > B}`); worst.now = Math.max(worst.now, err);
      worst.shift = Math.max(worst.shift, (Math.abs(knockOut(cp, ud, { ...m, B: bgkAdjustedBarrier(B, m.S, m.sigma, m.T, obs) }) - ko) / m.S) * 1e4);
    }
    expect(seen.size).toBe(8); expect(worst.shift).toBeGreaterThan(100); expect(worst.now).toBeLessThan(3); // 只移障碍会差一百多个基点
  });
  it("BGK 修正 vs 50 次观察的逐日积分:障碍离现价 1.5 个 σ√Δt 以外误差 < 0.1%", () => {
    for (const { cp, ud, obs, B, mkt, ko } of fx.discrete) {
      const c = { ...mkt, B }, bgk = barrierPrice(cp as CP, ud as UpDown, "out", c, obs), cont = knockOut(cp as CP, ud as UpDown, c);
      const steps = Math.abs(Math.log(B / mkt.S)) / (mkt.sigma * Math.sqrt(mkt.T / obs));
      if (steps > 1.5) expect(Math.abs(bgk / ko - 1), `B=${B}`).toBeLessThan(1e-3);
      expect(Math.abs(bgk - ko), `B=${B} 修正后应比连续监控更接近真值`).toBeLessThan(Math.abs(cont - ko));
      expect(bgkAdjustedBarrier(B, mkt.S, mkt.sigma, mkt.T, obs)).toBeLessThan(B);
    }
  });
});

describe("delta 反解与 SABR", () => {
  it("四种约定 × 10Δ/25Δ × call/put 的行权价", () => {
    for (const { name, cp, delta, conv, mkt: m, K } of fx.strike) {
      close(strikeFromDelta(cp as CP, delta, m.S, m.rd, m.rf, m.sigma, m.T, conv as DeltaConv), K, m.S, `${name} ${delta} ${cp} ${conv}`);
    }
  });
  it("Hagan 公式(β = 0、0.5、1)", () => {
    for (const { F, K, T, alpha, beta, rho, nu, vol } of fx.sabr) close(sabrVol(F, K, T, { alpha, beta, rho, nu }), vol, vol, `K=${K} β=${beta}`, 1e-10);
  });
});
