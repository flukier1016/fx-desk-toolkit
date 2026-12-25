/** vanna-volga 的参考值、不变量,以及它离完整模型有多远。
 *  exact 与 models 两组数由 scripts/reference/vannavolga.py 生成;公开出处的对照在 published.test.ts */
import { describe, it, expect } from "vitest";
import fx from "./vannavolga.fixture.json";
import { fwd, gk, gkPrice, vanna, volga, type CP } from "./gk";
import { barrierGreeks, barrierPrice, bgkAdjustedBarrier, type InOut, type UpDown } from "./barrier";
import { noTouch } from "./digital";
import { sabrVol } from "./sabr";
import { buildSmile } from "./surface";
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
  it("单边、双边不触碰,付本币或外币", () => {
    expect(check("nt", ({ vv }, r) => vv.noTouch(r.H!, r.ccy as Ccy)) + check("dnt", ({ vv }, r) => vv.doubleNoTouch(r.L!, r.U!, r.ccy as Ccy))).toBe(48);
  });
  it("敲出与敲入,连续或离散监控", () => {
    expect(check("ko", ({ vv }, r) => vv.barrier(r.cp as CP, r.ud as UpDown, "out", { K: r.K!, B: r.B! }, r.obs || undefined))).toBe(96);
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
    for (const s of SETS) each(s, (cp, ud, K, B) => {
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
    for (const s of SETS) for (const ud of UDS) for (const zb of [0.4, 0.7, 1.5, 2.5]) for (const zk of [-2, -0.8, 0.1, 0.6, 1.8]) {
      const K = s.at(zk), B = s.at(ud === "up" ? zb : -zb), [c, p] = CPS.map((cp) => s.vv.barrier(cp, ud, "out", { K, B })), a = s.vv.noTouch(B, "for"), n = s.vv.noTouch(B);
      near((c.price - p.price) / s.S, (a.price - K * n.price) / s.S, 1e-8, `${s.S} ${ud} K${K} B${B}`);
      onEdge += +[c, p].some((x, i) => x.price === 0 || Math.abs(x.price - s.van(CPS[i], K)) < 1e-12 * s.S);
    }
    expect(onEdge).toBeGreaterThan(20); // 这组参数确实碰到了边界
  });
  it("返还金:敲出时按触碰即付算,敲入时按不触碰算;离散监控用平移后的障碍", () => {
    for (const s of SETS) for (const ud of UDS) for (const obs of [undefined, 20]) {
      const K = s.at(0), B = s.at(ud === "up" ? 1 : -1), R = 0.02 * s.S, px = (io: InOut, rebate: number) => s.vv.barrier("call", ud, io, { K, B, rebate }, obs).price;
      const Be = obs ? bgkAdjustedBarrier(B, s.S, s.sigma, s.T, obs) : B;
      near(px("out", R) - px("out", 0), R * s.vv.oneTouch(Be, "hit").price, 1e-13 * s.S); near(px("in", R) - px("in", 0), R * s.vv.noTouch(Be).price, 1e-13 * s.S);
    }
  });
  it("三只对冲香草的 vega、vanna、volga 加起来等于合约的(连同返还金);平值香草只需要它自己", () => {
    for (const s of SETS) {
      each(s, (cp, ud, K, B) => {
        const c = { S: s.S, K, B, rd: s.rd, rf: s.rf, sigma: s.sigma, T: s.T, rebate: 0.03 * s.S }, q = s.vv.barrierHedge(cp, ud, "out", { K, B, rebate: c.rebate }), g = (f: (m: typeof c) => number) => q.reduce((a, l) => a + l.qty * f({ ...c, K: l.K }), 0);
        const f = (S: number, sigma: number) => barrierPrice(cp, ud, "out", { ...c, S, sigma }), e = 0.02 * s.sigma, scale = s.S * Math.sqrt(s.T);
        near(g((m) => gk("call", m).vega) / scale, (barrierGreeks(cp, ud, "out", c).vegaPct * 100) / scale, 1e-4);
        near((g(volga) * s.sigma) / scale, ((f(s.S, s.sigma + e) - 2 * f(s.S, s.sigma) + f(s.S, s.sigma - e)) / (e * e)) * s.sigma / scale, 2e-2);
        expect(Number.isFinite(g(vanna))).toBe(true);
      }, [1, 2]);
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
      for (const obs of [undefined, 12]) { expect(s.vv.barrier("call", ud, "out", { K, B, rebate: 0.1 }, obs).price).toBe(0.1); near(s.vv.barrier("call", ud, "in", { K, B }, obs).price, s.van("call", K), 1e-13 * s.S); }
      expect(s.vv.doubleNoTouch(s.at(0), s.at(1)).price).toBe(0); expect(s.vv.noTouch(s.S).price).toBe(0); near(s.vv.oneTouch(s.S).price, Math.exp(-s.rd * s.T), 1e-15);
    }
  });
  it("离散监控:观察越密越接近连续监控", () => {
    for (const s of SETS) for (const ud of UDS) {
      const c = { K: s.at(0), B: s.at(ud === "up" ? 1.2 : -1.2) }, lim = s.vv.barrier("call", ud, "out", c).price, gap = [50, 5000, 5e8].map((n) => Math.abs(s.vv.barrier("call", ud, "out", c, n).price - lim) / s.S);
      expect(gap[1]).toBeLessThan(gap[0]); expect(gap[2]).toBeLessThan(1e-6);
      near(s.vv.barrier("call", ud, "out", c, 50).weight, noTouch(s.S, bgkAdjustedBarrier(c.B, s.S, s.sigma, s.T, 50), s.rd, s.rf, s.sigma, s.T) * Math.exp(s.rd * s.T), 1e-14);
    }
  });
});

/** 微笑的 vanna-volga 离完整模型有多远。同一组香草价,Heston 与局部波动率给出的障碍价不同,取两者的中点当参照。
 *  这里只量误差,不要求相等;误差的数量级写进 ARCHITECTURE.md §7 */
describe("与 Heston、局部波动率两个完整模型比", () => {
  const { markets, rows } = fx.models as unknown as { markets: (typeof MKTS)[number][]; rows: [number, "nt" | CP, UpDown, number, number, number, number][] };
  const books = markets.map((q) => ({ q, vv: vannaVolga({ ...q, smile: buildSmile(q, "forward")! }) }));
  const mean = (x: number[]) => x.reduce((a, b) => a + Math.abs(b), 0) / x.length;
  /** 每条误差:单一波动率、整张合约都用 vanna-volga 的教科书写法、本文件的写法,以及两个模型相差的一半 */
  const errors = (keep: (r: (typeof rows)[number]) => boolean) => rows.filter(keep).map(([i, kind, ud, K, B, heston, local]) => {
    const { q, vv } = books[i], mid = (heston + local) / 2;
    if (kind === "nt") { const x = vv.noTouch(B); return { flat: x.flat - mid, textbook: NaN, ours: x.price - mid, gap: (heston - local) / 2 }; }
    const x = vv.barrier(kind, ud, "out", { K, B });
    const cost = vv.barrierHedge(kind, ud, "out", { K, B }).reduce((a, l) => a + l.qty * (gkPrice(l.cp, { ...q, K: l.K, sigma: l.sigma }) - gkPrice(l.cp, { ...q, K: l.K })), 0);
    return { flat: (x.flat - mid) / q.S, textbook: (Math.max(x.flat + x.weight * cost, 0) - mid) / q.S, ours: (x.price - mid) / q.S, gap: (heston - local) / 2 / q.S };
  });
  const reverse = (r: (typeof rows)[number]) => (r[1] === "call") === (r[2] === "up");
  it("不触碰:平均误差不到单一波动率的一半,和两个模型自己的分歧差不多大", () => {
    const e = errors((r) => r[1] === "nt"); expect(e.length).toBe(80);
    expect(mean(e.map((x) => x.ours))).toBeLessThan(0.5 * mean(e.map((x) => x.flat)));
    expect(mean(e.map((x) => x.ours))).toBeLessThan(1.1 * mean(e.map((x) => x.gap)));
  });
  it("普通敲出:平均误差不到单一波动率的三成;反向敲出不到四成,而且比教科书写法小", () => {
    const plain = errors((r) => r[1] !== "nt" && !reverse(r)), rev = errors((r) => r[1] !== "nt" && reverse(r)); expect([plain.length, rev.length]).toEqual([320, 273]);
    expect(mean(plain.map((x) => x.ours))).toBeLessThan(0.3 * mean(plain.map((x) => x.flat)));
    expect(mean(rev.map((x) => x.ours))).toBeLessThan(0.4 * mean(rev.map((x) => x.flat)));
    for (const e of [plain, rev]) expect(mean(e.map((x) => x.ours))).toBeLessThan(mean(e.map((x) => x.textbook)));
  });
  it("敲出远期的零成本执行价:误差不到只用 ATM 波动率的一半", () => {
    const flat: number[] = [], ours: number[] = [];
    for (const [i, kind, ud, , B, h, l] of rows) {
      if (kind !== "nt") continue;
      const { q, vv } = books[i], at = (cp: CP) => rows.filter((r) => r[0] === i && r[1] === cp && r[2] === ud && r[4] === B);
      const [K, c, p] = at("call").flatMap((x) => at("put").filter((y) => y[3] === x[3]).map((y) => [x[3], (x[5] + x[6]) / 2, (y[5] + y[6]) / 2]))[0]; // 同一障碍下行权价相同的一对看涨、看跌
      const truth = K + (c - p) / ((h + l) / 2); // 敲出看涨 − 敲出看跌 = (公平执行价 − K)·不触碰
      ours.push((vv.noTouch(B, "for").price / vv.noTouch(B).price - truth) / q.S);
      flat.push((noTouch(q.S, B, q.rd, q.rf, q.sigma, q.T, "for") / noTouch(q.S, B, q.rd, q.rf, q.sigma, q.T) - truth) / q.S);
    }
    expect(ours.length).toBe(80); expect(mean(ours)).toBeLessThan(0.5 * mean(flat));
  });
});
