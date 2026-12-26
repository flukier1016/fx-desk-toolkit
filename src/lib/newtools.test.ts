/** NDF、交叉汇率、波动率期限结构、客户结构:手算例子 + 不变量 */
import { describe, it, expect } from "vitest";
import { NDF_CCYS, ndfFair, ndfSettle, ndfValue, ndfYield, yieldGap } from "./ndf";
import { crossRate, crossVol, impliedCorr, triangular, type TwoWay, crossFormula } from "./cross";
import { buildVolCurve, type VolNode } from "./volterm";
import { vannaVolga } from "./vannavolga";
import { buildStructure, type Dir, type Structure, type StructId, type StructMkt } from "./structures";
import { addDays, isWeekend, parseIso } from "./dates";
import { fwd, gkPrice } from "./gk";
import { impliedRd, simpleToCont } from "./cip";
import { buildSmile, pairSmile } from "./surface";

describe("NDF", () => {
  it("公允价 ⇄ 隐含收益率互为反函数,利率相等且天数基准相同时等于即期", () => {
    for (const { basis } of NDF_CCYS) for (const days of [7, 91, 365]) for (const r of [-0.01, 0.019, 0.07]) {
      expect(ndfYield(7.2, ndfFair(7.2, r, 0.043, days, basis), 0.043, days, basis)).toBeCloseTo(r, 13);
    }
    expect(ndfFair(7.2, 0.04, 0.04, 91, "ACT/360")).toBeCloseTo(7.2, 14);
  });
  it("与连续复利的 CIP 反推一致", () => {
    const days = 91, usdCont = simpleToCont(0.043, days, "ACT/360"), y = ndfYield(7.2, 7.157, 0.043, days, "ACT/365");
    expect(impliedRd(7.2, 7.157, usdCont, days / 365, "continuous")).toBeCloseTo(simpleToCont(y, days, "ACT/365"), 13);
  });
  it("结算:买 100 万美元 @7.20,定盘 7.25 收 6,896.55 美元;买卖双方之和为 0", () => {
    expect(ndfSettle(1, 1e6, 7.2, 7.25)).toBeCloseTo(6896.5517, 3);
    expect(ndfSettle(1, 1e6, 7.2, 7.1) + ndfSettle(-1, 1e6, 7.2, 7.1)).toBe(0);
  });
  it("现值:约定价等于现行 NDF 时为 0;临近定盘时收敛到结算额", () => {
    expect(ndfValue(1, 1e6, 7.157, 7.157, 0.043, 91)).toBe(0);
    expect(ndfValue(-1, 1e6, 7.2, 7.1, 0.043, 0)).toBe(ndfSettle(-1, 1e6, 7.2, 7.1));
    expect(ndfValue(1, 1e6, 7.2, 7.25, 0.043, 90)).toBeCloseTo(6896.5517 / 1.01075, 3);
  });
  it("NDF 比境内远期高 130 点 ⇒ 隐含的人民币收益率高 73.2 bp", () => expect(yieldGap(7.17, 7.157, 7.2, 0.043, 91, "ACT/365")).toBeCloseTo(((0.013 / 7.2) * (1 + (0.043 * 91) / 360) * 365) / 91, 14));
});

describe("交叉汇率", () => {
  const q = (p: string, bid: number, ask: number): TwoWay => ({ base: p.slice(0, 3), quote: p.slice(3), bid, ask });
  const eur = q("EURUSD", 1.08, 1.0802), gbp = q("GBPUSD", 1.27, 1.2703), jpy = q("USDJPY", 155, 155.02), cnh = q("USDCNH", 7.21, 7.2105);
  it("手算:×(EURJPY)、÷(CNHJPY、EURGBP)", () => {
    const a = crossRate(eur, jpy, "EUR", "JPY")!;
    expect([a.bid, a.ask, crossFormula(a.signs, "EURUSD", "USDJPY")]).toEqual([1.08 * 155, expect.closeTo(1.0802 * 155.02, 10), "EURUSD × USDJPY"]);
    const b = crossRate(cnh, jpy, "CNH", "JPY")!;
    expect([b.bid, b.ask, crossFormula(b.signs, "USDCNH", "USDJPY")]).toEqual([expect.closeTo(155 / 7.2105, 12), expect.closeTo(155.02 / 7.21, 12), "USDJPY ÷ USDCNH"]);
    const c = crossRate(eur, gbp, "EUR", "GBP")!;
    expect([c.bid, c.ask, crossFormula(c.signs, "EURUSD", "GBPUSD")]).toEqual([expect.closeTo(1.08 / 1.2703, 12), expect.closeTo(1.0802 / 1.27, 12), "EURUSD ÷ GBPUSD"]);
  });
  it("倒过来报:买卖价互为倒数;买价永远低于卖价", () => {
    for (const [a, b, x, y] of [[eur, jpy, "EUR", "JPY"], [cnh, jpy, "CNH", "JPY"], [eur, gbp, "EUR", "GBP"]] as const) {
      const c = crossRate(a, b, x, y)!, r = crossRate(b, a, y, x)!;
      expect(r.bid).toBeCloseTo(1 / c.ask, 12); expect(r.ask).toBeCloseTo(1 / c.bid, 12);
      expect(c.bid).toBeLessThan(c.ask);
    }
  });
  it("凑不出共同货币时返回 null", () => {
    expect(crossRate(eur, q("AUDNZD", 1.1, 1.1002), "EUR", "NZD")).toBeNull();
    expect(crossRate(eur, eur, "EUR", "EUR")).toBeNull();
  });
  it("三角套利:利润等于真的走一圈剩下的钱", () => {
    const c = crossRate(eur, jpy, "EUR", "JPY")!;
    expect(triangular(c, { bid: 167.41, ask: 167.43 }).dir).toBeNull();
    const cheap = triangular(c, { bid: 167.3, ask: 167.35 }); // 直接买 1 EUR 花 167.35 JPY,再经美元卖掉
    expect(cheap.dir).toBe("buy-direct"); expect(cheap.profit).toBeCloseTo(1.08 * 155 - 167.35, 10);
    expect(triangular(c, { bid: 167.5, ask: 167.55 }).dir).toBe("sell-direct");
  });
  it("交叉波动率 ⇄ 隐含相关性;方向决定相关项的正负", () => {
    const ej = crossRate(eur, jpy, "EUR", "JPY")!.signs, eg = crossRate(eur, gbp, "EUR", "GBP")!.signs;
    expect(crossVol(eg, 0.075, 0.08, 1)).toBeCloseTo(0.005, 12);  // 同涨同跌,EURGBP 几乎不动
    expect(crossVol(ej, 0.075, 0.1, 1)).toBeCloseTo(0.175, 12);   // ln(EURJPY) = ln(EURUSD) + ln(USDJPY)
    for (const s of [ej, eg]) for (const rho of [-0.6, 0, 0.7]) expect(impliedCorr(s, 0.075, 0.1, crossVol(s, 0.075, 0.1, rho))).toBeCloseTo(rho, 12);
    expect(Math.abs(impliedCorr(eg, 0.05, 0.05, 0.2))).toBeGreaterThan(1); // 三个数不相容
  });
});

describe("波动率期限结构", () => {
  const t0 = parseIso("2026-12-25"); // 周五
  const nodes: VolNode[] = [["1W", 7, 0.05], ["1M", 31, 0.055], ["3M", 91, 0.06], ["1Y", 365, 0.065]].map(([label, n, vol]) => ({ label: label as string, day: addDays(t0, n as number), vol: vol as number }));
  const curve = buildVolCurve(t0, nodes)!;
  it("节点处精确复现,且与周末、事件权重无关", () => {
    const w = buildVolCurve(t0, nodes, 0.2, new Map([[addDays(t0, 5), 4]]))!;
    for (const n of nodes) { expect(curve.vol(n.day)).toBeCloseTo(n.vol, 14); expect(w.vol(n.day)).toBeCloseTo(n.vol, 14); }
  });
  it("2 个月的波动率按总方差手算", () => {
    const W1 = 0.055 ** 2 * 31, W3 = 0.06 ** 2 * 91;
    expect(curve.vol(addDays(t0, 61))).toBeCloseTo(Math.sqrt((W1 + (W3 - W1) * 0.5) / 61), 14);
  });
  it("方差可加:到 T1 的 + T1 到 T2 的远期 = 到 T2 的;水平曲线的远期波动率处处相同", () => {
    for (const [a, b] of [[3, 20], [31, 91], [100, 400]]) {
      const [x, y] = [addDays(t0, a), addDays(t0, b)];
      expect(curve.variance(x) + (curve.fwdVol(x, y) ** 2 * (b - a)) / 365).toBeCloseTo(curve.variance(y), 14);
    }
    const flat = buildVolCurve(t0, nodes.map((n) => ({ ...n, vol: 0.08 })))!;
    for (let d = 1; d < 500; d += 7) { expect(flat.vol(addDays(t0, d))).toBeCloseTo(0.08, 13); expect(flat.fwdVol(addDays(t0, d), addDays(t0, d + 9))).toBeCloseTo(0.08, 12); }
  });
  it("周末权重为 0:周日的总方差等于周五;事件日的单日方差是普通日的 4 倍", () => {
    const ev = addDays(t0, 19), w = buildVolCurve(t0, nodes, 0, new Map([[ev, 4]]))!;
    expect(isWeekend(addDays(t0, 16)) && isWeekend(addDays(t0, 15))).toBe(true);
    expect(w.variance(addDays(t0, 16))).toBe(w.variance(addDays(t0, 14)));
    const day = (d: number) => w.variance(d) - w.variance(addDays(d, -1));
    expect(day(ev) / day(addDays(ev, 1))).toBeCloseTo(4, 10);
  });
  it("总方差单调不减;出现下降时点名并给 NaN,不硬算", () => {
    let prev = 0;
    for (let d = 1; d < 500; d++) { const v = curve.variance(addDays(t0, d)); expect(v).toBeGreaterThanOrEqual(prev); prev = v; }
    const bad = buildVolCurve(t0, [nodes[0], { label: "1M", day: addDays(t0, 31), vol: 0.02 }])!;
    expect(bad.broken.map((n) => n.label)).toEqual(["1M"]);
    expect(bad.fwdVol(nodes[0].day, addDays(t0, 31))).toBeNaN();
  });
  it("坏输入返回 null", () => {
    expect(buildVolCurve(t0, [])).toBeNull();
    expect(buildVolCurve(t0, [{ label: "x", day: t0, vol: 0.05 }])).toBeNull();
    expect(buildVolCurve(t0, [nodes[0], nodes[0]])).toBeNull();
    expect(buildVolCurve(t0, [{ ...nodes[0], vol: NaN }])).toBeNull();
  });
});

describe("客户结构", () => {
  const flat = (S: number, rd: number, rf: number, T: number, v: number): StructMkt => ({ S, rd, rf, T, sigma: v, vol: () => v });
  const m = flat(7.2, 0.019, 0.043, 0.5, 0.055), F = fwd(m.S, m.rd, m.rf, m.T);
  const smile = pairSmile("USDCNY", { S: 7.2, rd: 0.019, rf: 0.043, T: 0.5, sigma: 0.055, rr25: 0.008, bf25: 0.003 })!;
  const sm: StructMkt = { ...m, vol: smile.vol, vv: vannaVolga({ ...m, smile }) };
  const ok = (x: ReturnType<typeof buildStructure>): Structure => { expect(typeof x, String(x)).toBe("object"); return x as Structure; };
  const CASES: [StructId, Dir, number, number][] = [
    ["range", "buy", F * 1.01, NaN], ["range", "sell", F * 0.99, NaN], ["participating", "buy", F * 1.01, NaN], ["participating", "sell", F * 0.99, NaN],
    ["seagull", "buy", F * 1.005, F * 1.04], ["seagull", "sell", F * 0.995, F * 0.96], ["ko-forward", "buy", NaN, 7.6], ["ko-forward", "sell", NaN, 6.8],
  ];
  it.each(CASES)("%s %s:平微笑和真实微笑下总权利金都为 0", (id, dir, K, K2) => {
    for (const mk of [m, sm]) expect(Math.abs(ok(buildStructure(id, dir, mk, K, K2)).net)).toBeLessThan(1e-10);
  });
  it("保护价等于远期时:区间远期、参与远期都退化成普通远期", () => {
    for (const dir of ["buy", "sell"] as const) {
      expect(ok(buildStructure("range", dir, m, F)).solved).toBeCloseTo(F, 9);
      expect(ok(buildStructure("participating", dir, m, F)).solved).toBeCloseTo(0, 9);
    }
  });
  it("保护价越宽,参与率越高", () => {
    const p = [1, 1.01, 1.02, 1.04].map((k) => ok(buildStructure("participating", "buy", sm, F * k)).solved);
    for (let i = 1; i < p.length; i++) expect(p[i]).toBeGreaterThan(p[i - 1]);
    expect(p[3]).toBeLessThan(1);
  });
  it("海鸥的封顶价推到很远就是区间远期;敲出障碍推到很远,执行价就是远期", () => {
    expect(ok(buildStructure("seagull", "buy", m, F * 1.01, F * 3)).solved).toBeCloseTo(ok(buildStructure("range", "buy", m, F * 1.01)).solved, 9);
    expect(ok(buildStructure("ko-forward", "buy", m, NaN, 7.2 * 4)).solved).toBeCloseTo(F, 9);
    expect(ok(buildStructure("ko-forward", "sell", m, NaN, 7.2 / 4)).solved).toBeCloseTo(F, 9);
  });
  it("敲出远期:买方拿到比远期低的价,卖方拿到比远期高的价", () => {
    expect(ok(buildStructure("ko-forward", "buy", m, NaN, 7.6)).solved).toBeLessThan(F);
    expect(ok(buildStructure("ko-forward", "sell", m, NaN, 6.8)).solved).toBeGreaterThan(F);
  });
  it("敲出远期计入微笑:执行价是两个不触碰价之比,同时给出只用 ATM 波动率的执行价;障碍推远仍是远期", () => {
    for (const [dir, B, far] of [["buy", 7.6, 7.2 * 4], ["sell", 6.8, 7.2 / 4]] as const) {
      const r = ok(buildStructure("ko-forward", dir, sm, NaN, B)), plain = ok(buildStructure("ko-forward", dir, m, NaN, B));
      expect(r.flat).toBeCloseTo(plain.solved, 12); expect(r.capped).toBe(false); expect(Math.sign(r.solved - F)).toBe(Math.sign(plain.solved - F));
      expect(r.solved).toBeCloseTo(sm.vv!.noTouch(B, "for").price / sm.vv!.noTouch(B).price, 10); expect(Math.abs(r.net)).toBeLessThan(1e-10);
      expect(r.legs.map((l) => l.price)).toEqual(r.legs.map((l) => sm.vv!.barrier(l.cp, dir === "buy" ? "up" : "down", "out", { K: r.solved, B }).price));
      expect(Math.abs(r.solved - plain.solved)).toBeGreaterThan(0.005); // 美元看涨贵 0.8 个波动率时,执行价差 50 pips 以上
      expect(ok(buildStructure("ko-forward", dir, sm, NaN, far)).solved).toBeCloseTo(F, 5);
    }
    // 高息货币那种很陡的微笑:修正撞上无套利边界,结果要标成只作参考
    const q = { S: 18, rd: 0.08, rf: 0.045, T: 1, sigma: 0.13, rr25: 0.045, bf25: 0.004 }, smile = buildSmile(q, "forward")!, hot = { ...q, vol: smile.vol, vv: vannaVolga({ ...q, smile }) };
    expect(ok(buildStructure("ko-forward", "sell", hot, NaN, 14)).capped).toBe(true); expect(ok(buildStructure("ko-forward", "buy", hot, NaN, 20.5)).capped).toBe(true);
  });
  it("到期实际汇率:保护价以外锁定,融资腿以内锁定,中间随市", () => {
    const r = ok(buildStructure("range", "buy", sm, F * 1.01));
    expect(r.rate(9)).toBeCloseTo(F * 1.01, 12); expect(r.rate(5)).toBeCloseTo(r.solved, 12); expect(r.rate(F)).toBeCloseTo(F, 12);
    const g = ok(buildStructure("seagull", "buy", sm, 7.2, 7.45)); // 封顶价以上保护只剩 0.25 的价差,市价每高 1 分客户就多付 1 分
    expect([7.3, 7.45, 8, 9].map(g.rate).map((x) => +x.toFixed(10))).toEqual([7.2, 7.2, 7.75, 8.75]); expect(g.rate(5)).toBeCloseTo(g.solved, 12);
    const s = ok(buildStructure("range", "sell", sm, F * 0.99));
    expect(s.rate(5)).toBeCloseTo(F * 0.99, 12); expect(s.rate(9)).toBeCloseTo(s.solved, 12);
    const p = ok(buildStructure("participating", "buy", sm, F * 1.01)); // 跌 0.5 时客户享受到的比例 = 参与率
    expect((F * 1.01 - p.rate(F * 1.01 - 0.5)) / 0.5).toBeCloseTo(p.solved, 12);
  });
  it("把货币对倒过来报:买外币变成卖外币", () => {
    const inv = flat(1 / m.S, m.rf, m.rd, m.T, m.sigma);
    // 两条腿行权价相同的结构,名义换算系数约掉,解互为倒数(参与率不变)
    expect(ok(buildStructure("ko-forward", "sell", inv, NaN, 1 / 7.6)).solved).toBeCloseTo(1 / ok(buildStructure("ko-forward", "buy", m, NaN, 7.6)).solved, 9);
    // 区间远期两条腿行权价不同:1 单位外币在另一侧是 K 单位,按各自的 K 加权后总价仍为 0
    const K = F * 1.01, k = ok(buildStructure("range", "buy", m, K)).solved;
    const px = (cp: "call" | "put", x: number) => gkPrice(cp, { S: inv.S, K: x, rd: inv.rd, rf: inv.rf, sigma: inv.sigma, T: inv.T });
    expect(K * px("put", 1 / K) - k * px("call", 1 / k)).toBeCloseTo(0, 9);
    expect(ok(buildStructure("participating", "sell", inv, 1 / (F * 1.01))).solved).toBeCloseTo(ok(buildStructure("participating", "buy", m, F * 1.01)).solved, 9);
  });
  it("摆错位置的输入给出原因,不硬解", () => {
    expect(buildStructure("range", "buy", m, F * 0.98)).toBe("side");
    expect(buildStructure("range", "sell", m, F * 1.02)).toBe("side");
    expect(buildStructure("seagull", "buy", m, 7.3, 7.25)).toBe("order");
    expect(buildStructure("ko-forward", "buy", m, NaN, 7.1)).toBe("order");
    expect(F).toBeLessThan(7.19); expect(buildStructure("ko-forward", "buy", m, NaN, 7.19)).toBe("order"); // 在远期之上、却在现价之下:起始就已经敲出
    expect(buildStructure("ko-forward", "buy", { S: 10, rd: 0.19, rf: 0.03, sigma: 0.02, T: 1, vol: () => 0.02 }, NaN, 10.02)).toBe("none"); // 远期在障碍外 8 个标准差,几乎必然敲出:硬算会给出障碍外的 11.73
    expect(buildStructure("range", "buy", m, NaN)).toBe("input");
    expect(buildStructure("seagull", "buy", m, 6.8, 7.1)).toBe("none"); // 实值价差太贵,卖看跌收不回来
  });
});
