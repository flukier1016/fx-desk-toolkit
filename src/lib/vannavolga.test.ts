/** vanna-volga 的参考值、不变量,以及它离完整模型有多远。
 *  exact 与 models 两组数由 scripts/reference/vannavolga.py 生成;公开出处的对照在 published.test.ts */
import { describe, it, expect } from "vitest";
import fx from "./vannavolga.fixture.json";
import { fwd, gk, gkPrice, vanna, volga, type CP } from "./gk";
import { barrierGreeks, barrierPrice, watched, type InOut, type UpDown } from "./barrier";
import { noTouch, oneTouch } from "./digital";
import { sabrVol } from "./sabr";
import { buildSmile, pairSmile } from "./surface";
import { PAIRS } from "./conventions";
import { defaultMarket } from "./marketState";
import { vannaVolga, type VvMkt, type VvPrice } from "./vannavolga";

const near = (got: number, want: number, tol: number, what = "") => expect(Math.abs(got - want), `${what} got ${got} want ${want}`).toBeLessThan(tol);
const CPS = ["call", "put"] as const, UDS = ["down", "up"] as const, CCYS = ["dom", "for"] as const;
type Ccy = (typeof CCYS)[number];

describe("40 位精度另算一遍", () => {
  const books = fx.exact.markets.map((x) => {
    const m: VvMkt = { ...x, smile: {
      rows: x.legs.map(([label, strike, sigma]) => ({ label: label as string, strike: strike as number, sigma: sigma as number })),
      vol: (K) => sabrVol(fwd(x.S, x.rd, x.rf, x.T), K, x.T, { alpha: x.alpha, beta: 1, rho: x.rho, nu: x.nu }),
    } };
    return { ...m, name: x.name, vv: vannaVolga(m) };
  });
  type Row = { m: number; kind: string; ccy?: string; cp?: string; ud?: string; H?: number; L?: number; U?: number; K?: number; B?: number; obs?: number; flat: number; price: number; weight: number; vanilla?: number; hedge?: number[] };
  const rows = fx.exact.rows as Row[];
  const check = (kind: string, f: (b: (typeof books)[number], r: Row) => VvPrice) => {
    const got = rows.filter((r) => r.kind === kind);
    for (const r of got) {
      const b = books[r.m], g = f(b, r), unit = r.ccy === "dom" ? 1 : b.S, w = `${b.name} ${JSON.stringify(r)}`;
      near(g.flat / unit, r.flat / unit, 1e-12, w); near(g.price / unit, r.price / unit, 1e-6, w); near(g.weight, r.weight, 1e-12, w);
    }
    return got.length;
  };
  it("单边(连续或离散监控)、双边不触碰,付本币或外币", () => {
    expect(check("nt", ({ vv }, r) => vv.noTouch(r.H!, r.ccy as Ccy, r.obs || undefined)) + check("dnt", ({ vv }, r) => vv.doubleNoTouch(r.L!, r.U!, r.ccy as Ccy))).toBe(80);
  });
  it("敲出与敲入,连续或离散监控", () => {
    expect(check("ko", ({ vv }, r) => vv.barrier(r.cp as CP, r.ud as UpDown, "out", { K: r.K!, B: r.B! }, r.obs || undefined))).toBe(192);
    for (const r of rows.filter((x) => x.kind === "ko")) {
      const { vv, S } = books[r.m], ki = vv.barrier(r.cp as CP, r.ud as UpDown, "in", { K: r.K!, B: r.B! }, r.obs || undefined);
      near(ki.price / S, (r.vanilla! - r.price) / S, 1e-6, JSON.stringify(r));
    }
  });
  it("三只对冲香草的数量", () => {
    for (const r of rows.filter((x) => x.kind === "ko")) {
      const q = books[r.m].vv.barrierHedge(r.cp as CP, r.ud as UpDown, "out", { K: r.K!, B: r.B! }, r.obs || undefined);
      q.forEach((l, i) => near(l.qty, r.hedge![i], 1e-5, `${l.label} ${JSON.stringify(r)}`));
    }
  });
});

/** 一组真实量级的市场:美元人民币看涨贵、美元日元看跌贵、欧元近似对称、负利率 */
const MKTS = [
  { S: 7.2, rd: 0.019, rf: 0.043, T: 0.25, sigma: 0.055, rr25: 0.008, bf25: 0.003 },
  { S: 155, rd: 0.005, rf: 0.045, T: 1, sigma: 0.1, rr25: -0.015, bf25: 0.004 },
  { S: 1.08, rd: 0.045, rf: 0.025, T: 1 / 12, sigma: 0.075, rr25: -0.002, bf25: 0.0025 },
  { S: 0.95, rd: -0.0075, rf: -0.005, T: 0.5, sigma: 0.06, rr25: -0.004, bf25: 0.002 },
];
const setup = (q: (typeof MKTS)[number]) => {
  const smile = buildSmile(q, "forward")!, sd = q.sigma * Math.sqrt(q.T);
  return { ...q, smile, vv: vannaVolga({ ...q, smile }), at: (z: number) => q.S * Math.exp(z * sd), van: (cp: CP, K: number, sigma = smile.vol(K)) => gkPrice(cp, { ...q, K, sigma }) };
};
const SETS = MKTS.map(setup);
/** 高息货币那种很陡的微笑:RR 是 ATM 的三分之一,修正会撞上无套利边界 */
const STEEP = setup({ S: 18, rd: 0.08, rf: 0.045, T: 1, sigma: 0.13, rr25: 0.045, bf25: 0.004 });
/** 利差比波动率大得多的:美元港币 1 年远期在现价下方 2.5 个标准差,美元里拉半年在上方 1.4 个 */
const WIDE = [
  { S: 7.8, rd: 0.015, rf: 0.043, T: 1, sigma: 0.011, rr25: -0.002, bf25: 0.001 },
  { S: 40, rd: 0.35, rf: 0.04, T: 0.5, sigma: 0.16, rr25: 0.04, bf25: 0.008 },
].map(setup);
/** 8 种敲入敲出 × 障碍远近 × 行权价 */
const each = (s: ReturnType<typeof setup>, f: (cp: CP, ud: UpDown, K: number, B: number) => void, zs = [0.4, 1, 2]) => {
  for (const cp of CPS) for (const ud of UDS) for (const zb of zs) for (const zk of [-1.2, -0.3, 0.5, 1.4]) f(cp, ud, s.at(zk), s.at(ud === "up" ? zb : -zb));
};

describe("恒等式", () => {
  it("微笑全平:修正为零", () => {
    for (const q of MKTS) {
      const s = setup({ ...q, rr25: 0, bf25: 0 });
      each(s, (cp, ud, K, B) => { for (const io of ["out", "in"] as const) { const x = s.vv.barrier(cp, ud, io, { K, B, rebate: 0.01 * s.S }); near(x.price / s.S, x.flat / s.S, 1e-8); } });
      for (const ccy of CCYS) for (const z of [-1.5, -0.3, 0.6, 2]) {
        const u = ccy === "dom" ? 1 : s.S, n = s.vv.noTouch(s.at(z), ccy), h = s.vv.oneTouch(s.at(z), "hit", ccy), d = s.vv.doubleNoTouch(s.at(-1), s.at(Math.abs(z)), ccy);
        for (const x of [n, h, d]) near(x.price / u, x.flat / u, 1e-7);
      }
    }
  });
  it("敲入 + 敲出 = 微笑上的香草(离散监控也成立)", () => {
    for (const s of [...SETS, ...WIDE]) each(s, (cp, ud, K, B) => {
      for (const obs of [undefined, 20]) {
        const [ko, ki] = (["out", "in"] as InOut[]).map((io) => s.vv.barrier(cp, ud, io, { K, B }, obs));
        near(ko.price + ki.price, s.van(cp, K), 1e-13 * s.S); expect(ko.price).toBeGreaterThanOrEqual(0); expect(ki.price).toBeGreaterThanOrEqual(0);
      }
    });
  });
  it("触碰 + 不触碰 = 贴现因子;触碰即付比到期付多一段利息", () => {
    for (const s of SETS) for (const z of [-2, -0.5, 0.5, 2]) {
      for (const ccy of CCYS) near(s.vv.oneTouch(s.at(z), "expiry", ccy).price + s.vv.noTouch(s.at(z), ccy).price, ccy === "dom" ? Math.exp(-s.rd * s.T) : s.S * Math.exp(-s.rf * s.T), 1e-13 * s.S);
      expect(Math.sign(s.vv.oneTouch(s.at(z), "hit").price - s.vv.oneTouch(s.at(z)).price)).toBe(Math.sign(s.rd));
    }
  });
  it("看涨敲出 − 看跌敲出 = 不触碰(付外币) − K·不触碰(付本币),有一边停在边界上也成立", () => {
    let onEdge = 0;
    for (const s of [...SETS, ...WIDE]) for (const ud of UDS) for (const zb of [0.4, 0.7, 1.5, 2.5]) for (const zk of [-2, -0.8, 0.1, 0.6, 1.8]) {
      const K = s.at(zk), B = s.at(ud === "up" ? zb : -zb), [c, p] = CPS.map((cp) => s.vv.barrier(cp, ud, "out", { K, B })), a = s.vv.noTouch(B, "for"), n = s.vv.noTouch(B);
      near((c.price - p.price) / s.S, (a.price - K * n.price) / s.S, 1e-8, `${s.S} ${ud} K${K} B${B}`);
      onEdge += +[c, p].some((x, i) => x.price === 0 || Math.abs(x.price - s.van(CPS[i], K)) < 1e-12 * s.S);
    }
    expect(onEdge).toBeGreaterThan(20); // 这组参数确实碰到了边界
  });
  it("返还金:敲出时按触碰即付算,敲入时按不触碰算;离散监控的触碰、不触碰也按同样的次数看", () => {
    for (const s of SETS) for (const ud of UDS) for (const obs of [undefined, 1, 20]) {
      const K = s.at(0), B = s.at(ud === "up" ? 1 : -1), R = 0.02 * s.S, px = (io: InOut, rebate: number) => s.vv.barrier("call", ud, io, { K, B, rebate }, obs).price;
      near(px("out", R) - px("out", 0), R * s.vv.oneTouch(B, "hit", "dom", obs).price, 1e-13 * s.S); near(px("in", R) - px("in", 0), R * s.vv.noTouch(B, "dom", obs).price, 1e-13 * s.S);
      near(s.vv.oneTouch(B, "expiry", "dom", obs).price + s.vv.noTouch(B, "dom", obs).price, Math.exp(-s.rd * s.T), 1e-13);
      if (obs) near(s.vv.oneTouch(B, "hit", "dom", obs).flat, watched("call", ud, { ...s, K, B }, obs).hit, 1e-14); // 理论价就是离散监控的触碰即付
    }
  });
  it("三只对冲香草的 vega、vanna、volga 加起来等于合约的(连同返还金);平值香草只需要它自己", () => {
    for (const s of SETS) {
      each(s, (cp, ud, K, B) => {
        const c = { S: s.S, K, B, rd: s.rd, rf: s.rf, sigma: s.sigma, T: s.T, rebate: 0.03 * s.S }, q = s.vv.barrierHedge(cp, ud, "out", { K, B, rebate: c.rebate }), g = (f: (m: typeof c) => number) => q.reduce((a, l) => a + l.qty * f({ ...c, K: l.K }), 0);
        const f = (S: number, sigma: number) => barrierPrice(cp, ud, "out", { ...c, S, sigma }), e = 0.02 * s.sigma, scale = s.S * Math.sqrt(s.T);
        near(g((m) => gk("call", m).vega) / scale, (barrierGreeks(cp, ud, "out", c).vegaPct * 100) / scale, 1e-4);
        near((g(volga) * s.sigma) / scale, ((f(s.S, s.sigma + e) - 2 * f(s.S, s.sigma) + f(s.S, s.sigma - e)) / (e * e)) * s.sigma / scale, 2e-2);
        const h = 2e-4 * s.S * s.sigma * Math.sqrt(s.T), vega = (S: number) => (f(S, s.sigma + 0.02 * e) - f(S, s.sigma - 0.02 * e)) / (0.04 * e);
        near(g(vanna) / Math.sqrt(s.T), (vega(s.S + h) - vega(s.S - h)) / (2 * h) / Math.sqrt(s.T), 1e-4);
      }, [1, 2]);
      const c25 = s.smile.rows.find((r) => r.label === "25ΔC")!.strike, t = { K: c25, B: s.at(-0.8) }; // 敲入和敲出的对冲加起来,就是那只香草自己
      const both = (["out", "in"] as InOut[]).map((io) => s.vv.barrierHedge("call", "down", io, t).map((l) => l.qty)); [0, 0, 1].forEach((want, i) => near(both[0][i] + both[1][i], want, 1e-6));
      const tight = { K: s.at(0), B: s.S * (1 - 1e-4) }, hs = 2e-5 * s.S, es = 1e-3 * s.sigma, q = s.vv.barrierHedge("call", "down", "out", tight); // 现价几乎贴着障碍:差分点不能跨过去
      const fl = (S: number, sigma: number) => barrierPrice("call", "down", "out", { ...tight, S, rd: s.rd, rf: s.rf, sigma, T: s.T }), vg = (S: number) => (fl(S, s.sigma + es) - fl(S, s.sigma - es)) / (2 * es), want = (vg(s.S + hs) - vg(s.S - hs)) / (2 * hs);
      near(q.reduce((a, l) => a + l.qty * vanna({ S: s.S, K: l.K, rd: s.rd, rf: s.rf, sigma: s.sigma, T: s.T }), 0) / want, 1, 1e-3);
      const atm = s.smile.rows.find((r) => r.label === "ATM")!.strike;
      const legs = s.vv.barrierHedge("call", "down", "out", { K: atm, B: s.at(-12) }); legs.forEach((l) => near(l.qty, l.label === "ATM" ? 1 : 0, 1e-6, l.label));
      expect(legs.map((l) => [l.label, l.cp, l.K, l.sigma])).toEqual([["25ΔP", "put"], ["ATM", "call"], ["25ΔC", "call"]].map(([label, cp]) => { const r = s.smile.rows.find((x) => x.label === label)!; return [label, cp, r.strike, r.sigma]; }));
    }
  });
});

describe("无套利边界", () => {
  type Set = ReturnType<typeof setup>;
  /** 到期落在 B 的一侧、付 1 本币:用很窄的看涨或看跌价差另算,不用 smileDigital */
  const digital = (s: Set, cp: CP, B: number) => { const h = 1e-4 * s.S, [a, b] = [B - h, B + h].map((k) => s.van(cp, k)); return Math.abs(b - a) / (2 * h); };
  /** 敲出期权不会比它的到期支付(只算障碍安全一侧)更贵 */
  const top = (s: Set, cp: CP, ud: UpDown, K: number, B: number) => {
    const beyond = cp === "call" ? K >= B : K <= B, cut = s.van(cp, B) + Math.abs(B - K) * digital(s, cp, B);
    return (cp === "call") === (ud === "down") ? (beyond ? s.van(cp, K) : cut) : beyond ? 0 : s.van(cp, K) - cut;
  };
  it("价格不为负、不超过到期支付;停在边界上而且越过太多的才标出来", () => {
    let flagged = 0, quiet = 0; // 标出来的;停在边界上但只越过一点、不标的
    const see = (x: VvPrice, max: number, unit: number, what: string) => {
      expect(x.price, what).toBeGreaterThanOrEqual(0); expect(x.price - max, what).toBeLessThan(1e-6 * unit);
      const edge = max > 1e-4 * unit && (x.price === 0 || Math.abs(x.price - max) < 1e-6 * unit); flagged += +x.capped; quiet += +(edge && !x.capped);
    };
    for (const s of [...SETS, STEEP]) {
      each(s, (cp, ud, K, B) => see(s.vv.barrier(cp, ud, "out", { K, B }), top(s, cp, ud, K, B), s.S, `${s.S} ${cp} ${ud} K${K} B${B}`));
      for (const z of [-2.5, -2, -1, 1, 2, 2.5]) see(s.vv.noTouch(s.at(z)), digital(s, z < 0 ? "call" : "put", s.at(z)), 1, `${s.S} nt ${z}`);
    }
    expect(flagged).toBeGreaterThan(10); expect(quiet).toBeGreaterThan(0);
    for (const z of [-2.5, -2]) { const x = STEEP.vv.noTouch(STEEP.at(z)); expect(x.capped).toBe(true); near(x.price, digital(STEEP, "call", STEEP.at(z)), 1e-7); }
  });
  it("越界的标记:付外币与付本币一致(容差都是赔付的 1%);只有返还金那张越界,整张也标", () => {
    for (const s of [...SETS, ...WIDE]) for (const z of [-3, -2, -1, -0.5, 0.5, 1, 2, 3]) for (const ccy of CCYS) expect(s.vv.noTouch(s.at(z), ccy).capped).toBe(false);
    for (const ccy of CCYS) expect([-2.2, -2, 1].map((z) => STEEP.vv.noTouch(STEEP.at(z), ccy).capped)).toEqual([true, true, false]);
    expect(CCYS.map((ccy) => STEEP.vv.noTouch(STEEP.at(-2.4), ccy).capped)).toEqual([true, false]); // 越过多少按赔付金额的百分比算,付外币的要乘即期
    // 双边:被单边的上下限夹动超过 1%,或者夹它的那个单边自己不可靠(第二组只动了 0.95%),都算;没夹到或只动一点不算
    expect([[1, 1], [2, 0.6], [2, 2], [1, 2], [0.6, 0.6]].map(([a, b]) => CCYS.map((ccy) => STEEP.vv.doubleNoTouch(STEEP.at(-a), STEEP.at(b), ccy).capped))).toEqual([true, true, true, false, false].map((x) => [x, x]));
    const hk = { ...defaultMarket("USDHKD"), T: 1 / 12 }, hv = vannaVolga({ ...hk, smile: pairSmile("USDHKD", hk)! }), sd = hk.sigma * Math.sqrt(hk.T);
    expect([[1, 1], [0.5, 1], [2, 2]].map(([a, b]) => hv.doubleNoTouch(hk.S * Math.exp(-a * sd), hk.S * Math.exp(b * sd)).capped)).toEqual([true, false, false]);
    const c = { K: STEEP.at(-2), B: STEEP.at(-2) }; expect(STEEP.vv.barrier("put", "down", "out", c).capped).toBe(false); expect(STEEP.vv.barrier("put", "down", "out", { ...c, rebate: 0.5 }).capped).toBe(true);
  });
  it("障碍越远,触碰越便宜;远期离现价好几个标准差时也一样", () => {
    for (const s of [...SETS, ...WIDE]) for (const side of [-1, 1]) for (const ccy of CCYS) {
      let last = Infinity;
      for (let i = 1; i <= 100; i++) { const p = s.vv.oneTouch(s.at(side * 0.04 * i), "expiry", ccy).price; expect(p - last, `${s.S} ${ccy} ${side * 0.04 * i}`).toBeLessThan(1e-12 * s.S); last = p; }
    }
    expect(WIDE.map((s) => [+s.vv.carry.toFixed(3), s.vv.wide])).toEqual([[-2.545, true], [1.37, true]]); expect(SETS.map((s) => s.vv.wide)).toEqual([false, false, false, false]);
  });
  it("微笑太陡时提示只作参考:过线之前区间放宽、价格往回走最多 3.5%,过线之后明显变大;各货币对的初值都没过线", () => {
    const zs = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3], at = (rr: number, bf: number, c = 0, T = 1) => setup({ S: 1, rd: 0.02 + (c * 0.1) / Math.sqrt(T), rf: 0.02, T, sigma: 0.1, rr25: rr * 0.1, bf25: bf * 0.1 });
    const back = (rr: number, bf: number) => Math.max(...[-1, 0, 1].flatMap((c) => [1 / 12, 1].map((T) => {
      const s = at(rr, bf, c, T), g = zs.map((a) => zs.map((b) => s.vv.doubleNoTouch(s.at(-a), s.at(b)).price)); let worst = 0;
      g.forEach((r, i) => r.forEach((x, j) => { for (const y of [g[i + 1]?.[j], r[j + 1]]) if (y !== undefined) worst = Math.max(worst, x - y); }));
      return worst;
    })));
    expect([at(0.499, 0.149), at(-0.499, 0.149), at(0.501, 0.05), at(-0.501, 0.05), at(0, 0.151)].map((s) => s.vv.steep)).toEqual([false, false, true, true, true]);
    for (const rr of [0.499, -0.499]) expect(back(rr, 0.149)).toBeLessThan(0.035);
    expect(back(0.67, 0.27)).toBeGreaterThan(0.05);
    for (const p of PAIRS) for (const T of [1 / 12, 0.25, 1, 2]) { const m = { ...defaultMarket(p.symbol), T }; expect(vannaVolga({ ...m, smile: pairSmile(p.symbol, m)! }).steep, `${p.symbol} ${T}`).toBe(false); }
  });
  it("利差大的界线是远期离现价 1 个标准差", () => expect([0.99, 1.01, -0.99, -1.01].map((c) => setup({ S: 1, rd: 0.02 + c * 0.1, rf: 0.02, T: 1, sigma: 0.1, rr25: 0, bf25: 0.002 }).vv.wide)).toEqual([false, true, false, true]));
  it("双边不触碰:不低于两个单边之和减贴现因子,不高于任何一个单边;区间越宽越贵", () => {
    const zs = [0.3, 0.6, 1, 1.5, 2, 3]; let floor = 0;
    for (const s of [...SETS, ...WIDE, STEEP]) for (const ccy of CCYS) {
      const df = ccy === "dom" ? Math.exp(-s.rd * s.T) : s.S * Math.exp(-s.rf * s.T), one = (z: number) => s.vv.noTouch(s.at(z), ccy).price, two = (a: number, b: number) => s.vv.doubleNoTouch(s.at(-a), s.at(b), ccy).price, tiny = 1e-12 * s.S;
      for (const a of zs) for (const [k, b] of zs.entries()) {
        const p = two(a, b), low = one(-a) + one(b) - df, what = `${s.S} ${ccy} ${a} ${b}`; floor += +(Math.abs(p - low) < tiny);
        expect(p - low, what).toBeGreaterThan(-tiny); expect(p - Math.min(one(-a), one(b)), what).toBeLessThan(tiny);
        if (k) { expect(p - two(a, zs[k - 1]), what).toBeGreaterThan(-tiny); expect(two(b, a) - two(zs[k - 1], a), what).toBeGreaterThan(-tiny); }
      }
    }
    expect(floor).toBeGreaterThan(20); // 这组参数确实碰到了下限
  });
});

describe("极限", () => {
  it("障碍远去:敲出变成微笑上的香草,不触碰变成贴现因子,双边变成单边", () => {
    const far = 25; // 微笑的尾部比正态厚得多:9 个标准差外的反向敲出还差名义的万分之一到三,那是真的,不是误差
    for (const s of SETS) {
      for (const cp of CPS) for (const ud of UDS) for (const zk of [-1, 0, 1]) {
        const K = s.at(zk), gap = (z: number) => (s.van(cp, K) - s.vv.barrier(cp, ud, "out", { K, B: s.at(ud === "up" ? z : -z) }).price) / s.S;
        near(gap(far), 0, 5e-6); expect(gap(9)).toBeLessThan(5e-4); expect(gap(9)).toBeGreaterThan(-1e-9);
        if ((cp === "call") === (ud === "down")) near(gap(9), 0, 1e-7); // 普通敲出:障碍在虚值一侧,收敛快得多
      }
      for (const z of [-far, far]) near(s.vv.noTouch(s.at(z)).price, Math.exp(-s.rd * s.T), 5e-6);
      near(s.vv.doubleNoTouch(s.at(-1), s.at(far)).price, s.vv.noTouch(s.at(-1)).price, 5e-6);
      near(s.vv.doubleNoTouch(s.at(-far), s.at(1), "for").price / s.S, s.vv.noTouch(s.at(1), "for").price / s.S, 5e-6);
    }
  });
  it("现价贴近障碍:敲出和不触碰归零", () => {
    for (const s of SETS) for (const ud of UDS) {
      const B = s.at(ud === "up" ? 1e-3 : -1e-3);
      for (const cp of CPS) expect(s.vv.barrier(cp, ud, "out", { K: s.at(ud === "up" ? -1 : 1), B }).price / s.S).toBeLessThan(2e-4);
      expect(s.vv.noTouch(B).price).toBeLessThan(5e-3); expect(s.vv.doubleNoTouch(s.at(-1e-3), s.at(1)).price).toBeLessThan(5e-3);
    }
  });
  it("已经碰到:敲出只剩返还金,敲入就是微笑上的香草,不触碰为零", () => {
    for (const s of SETS) for (const ud of UDS) for (const z of [0, 0.5]) {
      const B = s.at(ud === "up" ? -z : z), K = s.at(0.3);
      const cp: CP = ud === "down" ? "call" : "put"; // 普通敲出:行权价在障碍外侧,到期还有赔付;反向敲出在这里本来就是零
      for (const obs of [undefined, 12]) {
        if (!obs) { expect(s.vv.barrier(cp, ud, "out", { K, B, rebate: 0.1 }, obs).price).toBe(0.1); near(s.vv.barrier(cp, ud, "in", { K, B }, obs).price, s.van(cp, K), 1e-13 * s.S); }
        else {
          const ko = s.vv.barrier(cp, ud, "out", { K, B }, obs), withReb = s.vv.barrier(cp, ud, "out", { K, B, rebate: 0.1 }, obs);
          expect(ko.flat).toBeGreaterThan(0); near(withReb.price - ko.price, 0.1 * s.vv.oneTouch(B, "hit", "dom", obs).price, 1e-12 * s.S);
        }
      }
      expect(s.vv.doubleNoTouch(s.at(0), s.at(1)).price).toBe(0); expect(s.vv.noTouch(s.S).price).toBe(0); near(s.vv.oneTouch(s.S).price, Math.exp(-s.rd * s.T), 1e-15);
    }
  });
  it("触碰即付:障碍再远,与到期付之比仍是理论价的那个比例,不会变成舍入噪声;远到触碰价为零时也是零", () => {
    for (const s of [...SETS, ...WIDE]) for (const ccy of CCYS) for (const z of [-7, -4, -1, 1, 4, 7]) {
      const flat = (["hit", "expiry"] as const).map((t) => oneTouch(s.S, s.at(z), s.rd, s.rf, s.sigma, s.T, t, ccy)), [hit, late] = (["hit", "expiry"] as const).map((t) => s.vv.oneTouch(s.at(z), t, ccy).price);
      expect(late).toBeGreaterThan(0); near(hit / late / (flat[0] / flat[1]), 1, 1e-12, `${s.S} ${ccy} ${z}`);
    }
    const x = SETS[0].vv.oneTouch(SETS[0].at(60), "hit"); expect(x.flat).toBe(0); expect(x.price).toBeGreaterThanOrEqual(0); expect(x.price).toBeLessThan(1e-6);
  });
  it("离散监控:观察越密越接近连续监控", () => {
    for (const s of SETS) for (const ud of UDS) {
      const c = { K: s.at(0), B: s.at(ud === "up" ? 1.2 : -1.2) }, lim = s.vv.barrier("call", ud, "out", c).price, gap = [50, 5000, 5e8].map((n) => Math.abs(s.vv.barrier("call", ud, "out", c, n).price - lim) / s.S);
      expect(gap[1]).toBeLessThan(gap[0]); expect(gap[2]).toBeLessThan(1e-6);
      near(s.vv.barrier("call", ud, "out", c, 5e8).weight, s.vv.barrier("call", ud, "out", c).weight, 1e-4);
    }
  });
  it("离散监控:只看一次就是微笑上的欧式价;观察日一层套一层地加密,敲出只会更便宜", () => {
    for (const s of [...SETS, ...WIDE]) each(s, (cp, ud, K, B) => {
      const px = (n: number) => s.vv.barrier(cp, ud, "out", { K, B }, n).price / s.S, up = ud === "up", h = B * 1e-5;
      const below = (s.van("put", B + h) - s.van("put", B - h)) / (2 * h), df = Math.exp(-s.rd * s.T), safe = up ? below : df - below; // 到期落在安全一侧的概率 × 贴现,由看跌价差得到
      const g = Math.max(cp === "call" ? B - K : K - B, 0), all = s.van(cp, K), at = s.van(cp, B); // g:障碍处的赔付
      const want = up === (cp === "call") ? (g ? all - at - g * (df - safe) : 0) : g ? at + g * safe : all;
      near(px(1), want / s.S, 1e-8, `${s.S} ${cp} ${ud} K${K} B${B}`);
      if (!s.vv.wide) [2, 4, 8, 16, 32, 64].reduce((last, n) => { const p = px(n); expect(p, `${s.S} ${cp} ${ud} K${K} B${B} 看 ${n} 次`).toBeLessThanOrEqual(last + 3e-5); return p; }, px(1));
    });
  });
});

/** 微笑的 vanna-volga 离完整模型有多远。同一组香草价,Heston 与局部波动率给出的障碍价不同,取两者的中点当参照。
 *  平均误差就是 ARCHITECTURE.md §7 那张表,两边要一起改 */
describe("与 Heston、局部波动率两个完整模型比", () => {
  type Row = [market: number, kind: "nt" | "dnt" | CP, ud: UpDown | "", K: number, B: number, heston: number, local: number]; // dnt 的 K、B 是区间的下边和上边
  type Type = "nt" | "dnt" | "plain" | "reverse" | "forward";
  const { markets, rows } = fx.models as unknown as { markets: (typeof MKTS)[number][]; rows: Row[] };
  const books = markets.map((q) => ({ q, vv: vannaVolga({ ...q, smile: buildSmile(q, "forward")! }) }));
  /** 每条误差:单一波动率、整张合约都用 vanna-volga 的教科书写法、本文件的写法,以及两个模型相差的一半。触碰类以赔付的 % 计,其余以现价的 bp 计 */
  const errors = rows.map(([i, kind, ud, K, B, heston, local]) => {
    const { q, vv } = books[i], mid = (heston + local) / 2, bp = 1e4 / q.S, wide = vv.wide;
    if (kind === "nt" || kind === "dnt") { const x = kind === "nt" ? vv.noTouch(B) : vv.doubleNoTouch(K, B); return { type: kind as Type, wide, flat: 100 * (x.flat - mid), textbook: NaN, ours: 100 * (x.price - mid), gap: 50 * (heston - local) }; }
    const x = vv.barrier(kind, ud as UpDown, "out", { K, B }), type: Type = (kind === "call") === (ud === "up") ? "reverse" : "plain";
    const cost = vv.barrierHedge(kind, ud as UpDown, "out", { K, B }).reduce((a, l) => a + l.qty * (gkPrice(l.cp, { ...q, K: l.K, sigma: l.sigma }) - gkPrice(l.cp, { ...q, K: l.K })), 0);
    return { type, wide, flat: bp * (x.flat - mid), textbook: bp * (Math.max(x.flat + x.weight * cost, 0) - mid), ours: bp * (x.price - mid), gap: (bp * (heston - local)) / 2 };
  });
  // 敲出远期的零成本执行价:敲出看涨 − 敲出看跌 = (公平执行价 − K)·不触碰,用同一障碍、同一行权价的一对反推
  for (const [i, kind, ud, , B, h, l] of rows) {
    if (kind !== "nt") continue;
    const { q, vv } = books[i], of = (cp: CP) => rows.filter((r) => r[0] === i && r[1] === cp && r[2] === ud && r[4] === B), pair = of("call").flatMap((c) => of("put").filter((p) => p[3] === c[3]).map((p) => [c, p]))[0];
    if (!pair) continue; // 障碍太近,反向敲出那一边几乎不值钱,没有参照
    const [c, p] = pair, K = c[3], bp = 1e4 / q.S, fair = (n: number, a: number, b: number) => K + (a - b) / n, truth = fair((h + l) / 2, (c[5] + c[6]) / 2, (p[5] + p[6]) / 2);
    errors.push({ type: "forward", wide: vv.wide, flat: bp * (noTouch(q.S, B, q.rd, q.rf, q.sigma, q.T, "for") / noTouch(q.S, B, q.rd, q.rf, q.sigma, q.T) - truth), textbook: NaN, ours: bp * (vv.noTouch(B, "for").price / vv.noTouch(B).price - truth), gap: (bp * (fair(h, c[5], p[5]) - fair(l, c[6], p[6]))) / 2 });
  }
  // 类型、远期离现价是否超过 1 个标准差、条数;平均误差:只用 ATM 波动率、计入微笑、两个模型差的一半;计入微笑的最大误差
  it.each<[Type, boolean, number, number, number, number, number]>([
    ["nt", false, 100, 3.0, 1.4, 1.3, 7.2], ["dnt", false, 60, 4.3, 2.1, 3.3, 9.5], ["plain", false, 400, 10.6, 2.6, 2.7, 23], ["reverse", false, 340, 27, 8.3, 5.1, 103], ["forward", false, 100, 52, 22, 24, 149],
    ["nt", true, 20, 2.8, 1.95, 0.87, 8.6], ["dnt", true, 12, 3.4, 1.8, 2.0, 4.4], ["plain", true, 80, 13, 4.4, 3.1, 28], ["reverse", true, 56, 16.5, 5.1, 2.8, 35], ["forward", true, 17, 40, 21, 20, 136],
  ])("%s,远期离现价超过 1 个标准差 %s:平均和最大误差与文档一致", (type, wide, n, flat, ours, gap, worst) => {
    const e = errors.filter((x) => x.type === type && x.wide === wide), mean = (k: "flat" | "ours" | "gap") => e.reduce((a, x) => a + Math.abs(x[k]), 0) / e.length, close = (a: number, b: number) => near(a / b, 1, 0.03, `${type} ${wide}`);
    expect(e).toHaveLength(n); close(mean("flat"), flat); close(mean("ours"), ours); close(mean("gap"), gap); close(Math.max(...e.map((x) => Math.abs(x.ours))), worst);
  });
  it("敲出期权:平均误差比整张合约都用 vanna-volga 的教科书写法小,利差大时小得更多", () => {
    const ratio = (type: Type, wide: boolean) => { const e = errors.filter((x) => x.type === type && x.wide === wide), sum = (k: "ours" | "textbook") => e.reduce((a, x) => a + Math.abs(x[k]), 0); return sum("ours") / sum("textbook"); };
    expect(ratio("plain", false)).toBeLessThan(0.9); expect(ratio("reverse", false)).toBeLessThan(0.8); expect(ratio("plain", true)).toBeLessThan(0.75); expect(ratio("reverse", true)).toBeLessThan(0.5);
  });
});
