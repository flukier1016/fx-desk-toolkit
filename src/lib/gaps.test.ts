import { describe, it, expect } from "vitest";
import { inCoverage, FWD_TENORS, optionDates, pairCal, spotDate, tenorDate } from "./calendar";
import { addDays, diffDays, isWeekend, parseIso, toIso, weekendDays } from "./dates";
import { defaultDelta, mmBasis, pairConv } from "./conventions";
import { NDF_CCYS, yieldSpread } from "./ndf";
import { crossFormula, crossRate, triangular } from "./cross";
import { buildVolCurve } from "./volterm";
import { buildStructure } from "./structures";
import { buildSmile, pairSmile } from "./surface";
import { defaultMarket } from "./marketState";
import { payoffStats, preset, priceStrategy } from "./strategy";
import { BUCKETS, bucketRisk, parseBook, valueBook, type Position } from "./book";
import { barrierGreeks, barrierPrice } from "./barrier";
import { fwd, gk, gkPrice, strikeFromDelta, type DeltaConv } from "./gk";

/** 第二轮审查往代码里植入错误,这些地方原来的测试拦不住;期望值都是手算或 mpmath 另算的 */
const near = (a: number, b: number, tol: number, msg?: string) => expect(Math.abs(a - b), `${msg ?? ""} ${a} vs ${b}`).toBeLessThanOrEqual(tol);
const cal = (p: string) => pairCal(p.slice(0, 3), p.slice(3));
const spot = (p: string, day: string) => toIso(spotDate(parseIso(day), cal(p)));

describe("日历", () => {
  it("假日表的首尾两天都算覆盖到", () => expect(["2026-12-24", "2026-12-25", "2027-12-31", "2028-01-01"].map((x) => inCoverage(parseIso(x)))).toEqual([false, true, true, false]));
  it("T+1 的货币对", () => expect([spot("USDPHP", "2027-03-01"), spot("USDTRY", "2027-03-01"), spot("USDCAD", "2027-03-01"), spot("USDMXN", "2027-03-01")]).toEqual(["2027-03-02", "2027-03-02", "2027-03-02", "2027-03-03"]));
  it("月末对月末:即期是 2 月最后营业日 26 日,1M 是 3 月 31 日,不是 26 日之后的 30 日", () => {
    const at = (t: string) => toIso(tenorDate(parseIso("2027-02-26"), FWD_TENORS.find((x) => x.label === t)!, cal("EURUSD")));
    expect([at("1M"), at("2M"), at("1Y")]).toEqual(["2027-03-31", "2027-04-30", "2028-02-29"]);
    expect(toIso(tenorDate(parseIso("2027-06-30"), FWD_TENORS.find((x) => x.label === "1M")!, cal("EURUSD")))).toBe("2027-07-30"); // 7 月 31 日是周六,退一天到周五
  });
  it("两天之间有几个周六周日:和逐日数的一样", () => {
    const t0 = parseIso("1968-12-25"); let seed = 7; const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    for (let k = 0; k < 400; k++) { const from = addDays(t0, rnd(30000)), n = rnd(40); let s = 0; for (let i = 1; i <= n; i++) if (isWeekend(addDays(from, i))) s++; expect(weekendDays(from, addDays(from, n)), `${toIso(from)} + ${n}`).toBe(s); }
  });
  it.each([
    ["GBPUSD", "2026-12-23", "2026-12-29", "12 月 28 日英国补假"], ["USDCNY", "2027-09-13", "2027-09-16", "15 日中秋"], ["USDCHF", "2027-05-13", "2027-05-18", "17 日圣灵降临节"],
    ["USDCAD", "2027-07-30", "2027-08-03", "2 日市政假日"], ["USDJPY", "2027-02-22", "2027-02-25", "23 日天皇诞辰不计数"],
  ])("%s %s → %s(%s)", (p, day, want) => expect(spot(p, day)).toBe(want));
  it("期权:交割日永远等于到期日的即期日(元旦挤掉的那天除外)", () => {
    for (const p of ["EURUSD", "USDJPY", "USDCNY", "USDCNH", "GBPUSD", "USDCAD"]) for (let t = parseIso("2027-01-04"); t < parseIso("2027-03-01"); t = addDays(t, 1)) for (const x of FWD_TENORS) {
      if (new Date(t).getUTCDay() % 6 === 0) continue;
      const { expiry, delivery } = optionDates(t, x, cal(p)); if (!inCoverage(delivery)) continue;
      const own = spotDate(expiry, cal(p)); expect(own <= delivery, `${p} ${toIso(t)} ${x.label}`).toBe(true);
      if (own !== delivery) expect([...Array(6)].map((_, i) => toIso(addDays(expiry, i + 1))).some((s) => s.endsWith("-01-01") || p === "USDCNY"), `${p} ${toIso(t)} ${x.label}`).toBe(true);
    }
  });
});

describe("天数基准、套利、期限结构", () => {
  it("货币市场基准:SGD、INR 是 ACT/365", () => { expect([mmBasis("SGD"), mmBasis("CNY"), mmBasis("GBP"), mmBasis("AUD"), mmBasis("CAD"), mmBasis("USD"), mmBasis("EUR"), mmBasis("CHF")]).toEqual(["ACT/365", "ACT/365", "ACT/365", "ACT/365", "ACT/365", "ACT/360", "ACT/360", "ACT/360"]); expect(NDF_CCYS.find((x) => x.ccy === "INR")!.basis).toBe("ACT/365"); });
  it("没有套利时,报的是差得较少的那个方向:7.06 − 7.20 = −0.14", () => near(triangular({ bid: 7.0, ask: 7.2 }, { bid: 7.06, ask: 7.15 }).profit, -0.14, 1e-12));
  const t0 = parseIso("2026-12-25"), day = (n: number) => addDays(t0, n), node = (n: number, vol: number) => ({ label: `${n}`, day: day(n), vol });
  it("事件日落在周末,用事件的权重:周末 0、26 日权重 2,占 7 份里的 2 份", () => near(buildVolCurve(t0, [node(7, 0.1)], 0, new Map([[day(1), 2]]))!.variance(day(1)) * 365, 0.02, 1e-14));
  it("两个节点只隔一个周末而周末权重为 0:按日历日分摊", () => near(buildVolCurve(t0, [node(7, 0.1), node(9, 0.11)], 0)!.vol(day(8)), Math.sqrt((0.07 + 0.1089) / 2 / 8), 1e-14));
  it("两个节点只隔一个周末,周末权重为 0:方差全算在周一,周六周日不动", () => {
    const c = buildVolCurve(t0, [node(7, 0.1), node(10, 0.11)], 0)!; for (const n of [8, 9]) near(c.variance(day(n)) * 365, 0.07, 1e-14, `第 ${n} 天`); near(c.variance(day(10)) * 365, 0.121, 1e-14);
  });
  it("事件日、周末、平日的权重逐日加起来就是这一段的合计", () => {
    const evs = new Map([[day(1), 2], [day(30), 4], [day(33), 0], [day(40), 5], [day(91), 3], [day(200), 9]]), w = (n: number) => evs.get(day(n)) ?? (isWeekend(day(n)) ? 0.3 : 1), c = buildVolCurve(t0, [node(30, 0.05), node(91, 0.06)], 0.3, evs)!;
    const sum = (a: number, b: number) => { let s = 0; for (let n = a + 1; n <= b; n++) s += w(n); return s; }, W = [0.05 ** 2 * 30, 0.06 ** 2 * 91];
    for (const n of [1, 2, 3, 29, 30]) near(c.variance(day(n)) * 365, (W[0] * sum(0, n)) / sum(0, 30), 1e-14, `第 ${n} 天`);
    for (const n of [31, 33, 40, 90, 91, 92, 200, 400]) near(c.variance(day(n)) * 365, W[0] + ((W[1] - W[0]) * sum(30, n)) / sum(30, 91), 1e-13, `第 ${n} 天`);
  });
  it("期限误填成 100 万年也立刻算得出:不逐日数", () => { for (let i = 0; i < 20; i++) near(buildVolCurve(t0, [node(91, 0.06)], 0.3)!.vol(day(365e6 + i)), 0.06, 1e-7); });
  it("负的权重不接受", () => { expect(buildVolCurve(t0, [node(7, 0.1)], -0.5)).toBeNull(); expect(buildVolCurve(t0, [node(7, 0.1)], 1, new Map([[day(1), -1]]))).toBeNull(); });
  it("总方差持平不算日历套利,少一点才算", () => { expect(buildVolCurve(t0, [node(1, 0.2), node(4, 0.1)])!.broken).toEqual([]); expect(buildVolCurve(t0, [node(1, 0.2), node(4, 0.0999)])!.broken.map((n) => n.label)).toEqual(["4"]); });
});

describe("微笑", () => {
  const eur = { S: 1.1, rd: 0.043, rf: 0.022 };
  it("1 年以上改用远期 delta:25Δ 看涨的 ln(K/F) = 0.67449σ√T + σ²T/2", () => {
    const m = pairSmile("EURUSD", { ...eur, T: 2, sigma: 0.08, rr25: -0.01, bf25: 0.002 })!, r = m.rows.find((x) => x.label === "25ΔC")!;
    near(Math.log(r.strike / m.F), 0.6744897501960817 * r.sigma * Math.SQRT2 + r.sigma ** 2, 1e-9);
  });
  it("行权价顺序颠倒的报价不接受", () => expect(buildSmile({ S: 1, rd: 0.03, rf: 0.02, T: 0.25, sigma: 0.2, rr25: -0.3, bf25: -0.04 }, "spot")).toBeNull());
  it("市场宽跨:报价全平或 RR 为零时,换算前后的 BF 相同(原先会跑出好几个百分点)", () => {
    for (const conv of ["spot", "forward", "pa-spot", "pa-forward"] as DeltaConv[]) for (const T of [1 / 52, 0.25, 1, 2, 5]) for (const sigma of [0.05, 0.1]) for (const bf25 of [0, 1e-6, 0.0005, 0.01]) {
      const m = buildSmile({ ...eur, T, sigma, rr25: 0, bf25 }, conv, false, "dns", "market")!;
      near(m.bf25, bf25, 2e-8, `${conv} T=${T}`); expect(m.exact, `${conv} T=${T} bf=${bf25}`).toBe(true);
    }
  });
  it("市场宽跨:RR 很小、BF 为零或略负时,结果仍在报价附近,拟合不了会标出来", () => {
    for (const conv of ["spot", "pa-spot", "pa-forward"] as DeltaConv[]) for (const T of [1 / 52, 0.25, 1, 5]) for (const rr25 of [-0.01, -1e-4, 1e-5, 1e-3, 0.01]) for (const bf25 of [-0.001, -1e-4, 0, 1e-4]) {
      const m = buildSmile({ ...eur, T, sigma: 0.08, rr25, bf25 }, conv, false, "dns", "market")!;
      near(m.bf25, bf25, 0.03 * Math.abs(rr25) + (5 * rr25 ** 2) / 0.08 + 1e-7, // 两种口径的差:PA 下两条腿 vega 不对称,是 RR 的一阶小量;其余是二阶
        `${conv} T=${T} rr=${rr25} bf=${bf25}`);
      if (!m.exact) continue;
      const ms = 0.08 + bf25, sum = (vol: (K: number) => number) => (["call", "put"] as const).reduce((a, cp) => { const K = strikeFromDelta(cp, 0.25, eur.S, eur.rd, eur.rf, ms, T, conv); return a + gkPrice(cp, { ...eur, T, K, sigma: vol(K) }); }, 0);
      near(sum(m.vol), sum(() => ms), 2e-9, `${conv} T=${T} rr=${rr25} bf=${bf25}`);
    }
  });
});

describe("组合策略的 25Δ 预设", () => {
  const m = defaultMarket("USDCNY"), smile = pairSmile("USDCNY", m)!, make = (id: "rr25" | "straddle", on = true) => preset(id, m, m.sigma, "forward", "atmf", on ? smile.rows : undefined).map((l) => ({ ...l, sigma: smile.vol(l.K) }));
  it("给了微笑的锚点就用它的行权价:7.3117 / 7.0303;只按 ATM σ 反解是 7.2937 / 7.0281", () => {
    expect(make("rr25").map((l) => l.K.toFixed(4))).toEqual(["7.3117", "7.0303"]); expect(make("rr25", false).map((l) => l.K.toFixed(4))).toEqual(["7.2937", "7.0281"]);
  });
  it("买入风险逆转的权利金,等于两只 25Δ 期权按各自的 σ 相减", () => {
    const { S, rd, rf, T } = m, [p, , c] = ["25ΔP", "ATM", "25ΔC"].map((x) => smile.rows.find((r) => r.label === x)!), px = (cp: "call" | "put", r: typeof p) => gkPrice(cp, { S, rd, rf, T, K: r.strike, sigma: r.sigma });
    near(priceStrategy(make("rr25"), { S, rd, rf, T }).price, px("call", c) - px("put", p), 1e-7);
  });
  it("跨式两种取法是同一个行权价", () => expect(make("straddle").map((l) => l.K)).toEqual(make("straddle", false).map((l) => l.K)));
});

describe("结构、策略、头寸、障碍", () => {
  const m = { S: 7.2, rd: 0.02, rf: 0.01, T: 1, sigma: 0.06, vol: () => 0.06 }, F = fwd(7.2, 0.02, 0.01, 1);
  it("保护价比远期差 0.5% 也不接受:零成本做不出来", () => { expect(buildStructure("range", "buy", m, 0.995 * F)).toBe("side"); expect(buildStructure("range", "sell", m, 1.005 * F)).toBe("side"); });
  it("损益恰好在行权价处为零:合成远期的平衡点就是远期", () => { const be = payoffStats([{ cp: "call", K: F, qty: 1, sigma: 0.06 }, { cp: "put", K: F, qty: -1, sigma: 0.06 }], { S: 7.2, rd: 0.02, rf: 0.01, T: 1 }).breakevens; expect(be).toHaveLength(1); near(be[0], 7.2 * Math.exp(0.01), 1e-9); });
  it("买卖同一张香草:损益恒为零,没有平衡点;中间一段恰好为零时,报这一段的两头", () => {
    const m0 = { S: 7.2, rd: 0, rf: 0, T: 1 }, leg = (cp: "call" | "put", K: number, qty: number, sigma = 0.06) => ({ cp, K, qty, sigma });
    expect(payoffStats([leg("call", 7.2, 1), leg("call", 7.2, -1)], m0)).toEqual({ breakevens: [], maxGain: 0, maxLoss: 0 });
    const K = strikeFromDelta("put", 0.25, 7.2, 0, 0, 0.06, 1, "forward"), up = (7.2 * 7.2) / K; // 对数对称、零利率:两条腿不等价,用数量配平到零成本
    const q = gkPrice("call", { ...m0, K: up, sigma: 0.06 }) / gkPrice("put", { ...m0, K, sigma: 0.06 }), s = payoffStats([leg("call", up, 1), leg("put", K, -q)], m0);
    expect(s.breakevens).toHaveLength(2); near(s.breakevens[0], K, 1e-12); near(s.breakevens[1], up, 1e-12);
  });
  it("恰好 7 天算 1 周内;缺名义的记录读不进来", () => {
    const p: Position = { id: "a", ts: 0, pair: "USDCNY", side: "buy", cp: "call", K: 7.2, sigma: 0.06, notional: 1e6, expiry: "2027-01-01", note: "" }, now = parseIso("2026-12-25");
    expect(bucketRisk(valueBook([p], { ...m, pair: "USDCNY" }, now)).map((b) => b.n)).toEqual([1, 0, 0, 0, 0, 0]);
    const at = (iso: string) => bucketRisk(valueBook([{ ...p, expiry: iso }], { ...m, pair: "USDCNY" }, now)).find((b) => b.n)!.label;
    expect([at("2027-01-06"), at("2027-01-07"), at("2027-02-08"), at("2027-02-09")]).toEqual(["1W 以内", "1M", "1M", "3M"]); // 12、13、45、46 天:上界含在本桶
    expect([105, 106, 195, 196, 380, 381].map((d) => at(toIso(addDays(now, d))))).toEqual(["3M", "6M", "6M", "1Y", "1Y", "1Y 以上"]);
    const { notional: _, ...bad } = p; expect(parseBook([bad, p], { pair: "USDCNY", S: 7.2 }, 0)).toHaveLength(1);
  });
  const c = { S: 100, K: 100, rd: 0.03, rf: 0.01, sigma: 0.2, T: 1 };
  it("离散监控:vega 按逐次积分随 σ 变(逐次积分 0.1790581,平移不动的话是 0.0971940)", () => near(barrierGreeks("call", "down", "out", { ...c, B: 95 }, 12).vegaPct, 0.1790580953, 1e-6));
  it("离散监控:贴着障碍时 delta 仍按离散价差分,不把连续监控的跳变混进来", () => {
    const x = { ...c, B: 99.999 }, g = barrierGreeks("call", "down", "out", x, 1e8), at = (S: number) => barrierPrice("call", "down", "out", { ...x, S }, 1e8);
    near(g.delta, (at(100.0005) - at(99.9995)) / 0.001, 1e-4); expect(g.delta).toBeGreaterThan(0.9); expect(g.delta).toBeLessThan(1.2); // 步长收到障碍距离的一半,差分点留在障碍上方
    expect(Math.abs(g.delta - barrierGreeks("call", "down", "out", x).delta)).toBeGreaterThan(0.05); // 连续监控在这里的 delta 是另一回事
  });
  it("紧贴障碍:差分点不越过障碍(mpmath delta 1.1469418、gamma −0.0114689)", () => { const g = barrierGreeks("call", "down", "out", { ...c, B: 99.999 }); near(g.delta, 1.146941773, 1e-6); near(g.gamma, -0.01146891579, 2e-3); });
  it("利差比波动率大得多:障碍附近的价格在万分之几里就变完,差分步长要跟着缩(逐次积分)", () => {
    const x = { S: 1, K: 1.005, B: 0.99975, rd: 0.2, rf: 0, sigma: 0.01, T: 0.25 }, g = barrierGreeks("call", "down", "in", x, 250), at = (S: number, sigma = x.sigma) => barrierPrice("call", "down", "in", { ...x, S, sigma }, 250);
    near(g.price, 0.007365567457547, 1e-12); near(g.delta, (at(x.S + 1e-6) - at(x.S - 1e-6)) / 2e-6, 2e-3); near(g.vegaPct, ((at(x.S, x.sigma + 1e-5) - at(x.S, x.sigma - 1e-5)) / 2e-5) * 0.01, 1e-5);
  });
  it("敲入、敲出的希腊字母加起来等于香草", () => { const a = barrierGreeks("call", "down", "out", { ...c, B: 95 }), b = barrierGreeks("call", "down", "in", { ...c, B: 95 }), v = gk("call", c); near(a.delta + b.delta, v.deltaSpot, 1e-6); near(a.vegaPct + b.vegaPct, v.vegaPct, 1e-6); });
});

describe("第二轮数值对拍查出的约定边界", () => {
  const workdays = (from: string, to: string) => { const out: number[] = []; for (let t = parseIso(from); t <= parseIso(to); t = addDays(t, 1)) if (!isWeekend(t)) out.push(t); return out; };
  const days = (p: string, t: number, label: string) => diffDays(t, optionDates(t, FWD_TENORS.find((x) => x.label === label)!, cal(p)).expiry);
  it("标准 1Y 到期即使有 376 天,也按表内约定,不切成远期 delta;18 个月才切", () => {
    for (const p of ["EURUSD", "USDJPY", "AUDUSD"]) for (const t of workdays("2026-12-28", "2027-06-30")) expect(defaultDelta(pairConv(p), days(p, t, "1Y") / 365)).toBe(pairConv(p).delta);
    expect([defaultDelta(pairConv("USDJPY"), 1.5), defaultDelta(pairConv("EURUSD"), 1.5)]).toEqual(["pa-forward", "forward"]);
  });
  it("标准期限落在自己的到期桶里", () => {
    const bucket = (d: number) => BUCKETS.find((b) => d <= b.max)!.label;
    for (const p of ["EURUSD", "USDJPY", "USDCNH", "USDCNY"]) for (const l of ["1M", "3M", "6M", "1Y"]) for (const t of workdays("2026-12-28", l === "1Y" ? "2026-12-31" : l === "6M" ? "2027-06-30" : l === "3M" ? "2027-09-30" : "2027-11-30")) expect(bucket(days(p, t, l)), `${p} ${toIso(t)} ${l}`).toBe(l);
    expect(days("USDCNY", parseIso("2027-09-30"), "1M")).toBe(41); // 国庆前成交的最长
  });
  it("2028 年元旦逢周六:英镑、澳元、加元周一补假", () => expect([spot("GBPUSD", "2027-12-30"), spot("AUDUSD", "2027-12-30"), spot("USDCAD", "2027-12-31")]).toEqual(["2028-01-04", "2028-01-04", "2028-01-04"]));
  it("没收录的货币对原样保留、不估值;只有旧记录没写货币对时才猜", () => {
    const raw = { id: "a", side: "buy", cp: "call", K: 0.88, sigma: 0.08, notional: 1e6, expiry: "2027-06-30" }, eur = { pair: "EURUSD", S: 1.08, rd: 0.043, rf: 0.021, sigma: 0.075, T: 0.25 };
    const [chf, old] = parseBook([{ ...raw, pair: "USDCHF" }, raw], eur, 0);
    expect([chf.pair, old.pair]).toEqual(["USDCHF", "EURUSD"]); expect(valueBook([chf], eur, parseIso("2026-12-28"))[0]).toMatchObject({ status: "other-pair", risk: null });
  });
  it("合成公式的写法算出来就是合成价(四种方向)", () => {
    const px: Record<string, number> = { EURUSD: 1.08, USDJPY: 155, USDCNH: 7.21, GBPUSD: 1.27 }, q = (p: string) => ({ base: p.slice(0, 3), quote: p.slice(3), bid: px[p], ask: px[p] });
    for (const [a, b, base, quote, text] of [["EURUSD", "USDJPY", "EUR", "JPY", "EURUSD × USDJPY"], ["USDJPY", "EURUSD", "JPY", "EUR", "1 ÷ (USDJPY × EURUSD)"], ["EURUSD", "GBPUSD", "EUR", "GBP", "EURUSD ÷ GBPUSD"], ["USDJPY", "USDCNH", "JPY", "CNH", "USDCNH ÷ USDJPY"]]) {
      const x = crossRate(q(a), q(b), base, quote)!; expect(crossFormula(x.signs, a, b)).toBe(text);
      const [l, r] = [px[a], px[b]], v = text.startsWith("1 ÷") ? 1 / (l * r) : text.includes("×") ? l * r : text.startsWith(a) ? l / r : r / l; near(x.bid, v, 1e-12 * v);
    }
  });
  it("与美元的利差先统一天数基准:1.90%(ACT/365)对 4.30%(ACT/360)差 −2.4597%", () => { near(yieldSpread(0.019, 0.043, "ACT/365"), 0.019 - (0.043 * 365) / 360, 1e-15); near(yieldSpread(0.02, 0.043, "ACT/360"), -0.023, 1e-15); });
  it("几乎贴在障碍上不给 gamma,价格和 delta 照给", () => { const g = barrierGreeks("call", "up", "out", { S: 1.08, K: 1.06, B: 1.08 * (1 + 1e-7), rd: 0.04, rf: 0.02, sigma: 0.08, T: 0.25 }); expect(g.gamma).toBeNaN(); expect(Number.isFinite(g.price + g.delta)).toBe(true); });
});
