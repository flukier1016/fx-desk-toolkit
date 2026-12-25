import { describe, it, expect } from "vitest";
import { DEFAULT_MARKET, defaultMarket, isPair, marketErrors, patchMarket, PRICING, sanitizeMarket, parseMarketJson, switchPair, remember } from "./marketState";
import { PAIRS, defaultDelta, initRate } from "./conventions";
import { calibrateSabr } from "./sabr";
import { smileNodes, smileStrikes } from "./smile";
import { fwd } from "./gk";
import { decimals, fmt, fmtPct, fmtSigned, plain } from "./format";

describe("市场参数的读回与导入", () => {
  it("往返:导出再导入完全一致", () => {
    const m = { ...defaultMarket("USDJPY"), S: 150.12, rd: -0.001, rr25: -0.012, T: 0.5, notional: 5e6 };
    expect(parseMarketJson(JSON.stringify(m))).toEqual({ state: m, fixed: [] });
  });
  it("期限填成天数(超过 100 年视为填错):提示、不进存档、不进导入", () => {
    expect(marketErrors({ ...DEFAULT_MARKET, T: 100 })).toEqual([]);
    expect(marketErrors({ ...DEFAULT_MARKET, T: 365 })).toHaveLength(1);
    expect(sanitizeMarket({ ...DEFAULT_MARKET, T: 1e12 }).state.T).toBe(DEFAULT_MARKET.T);
  });
  it("波动率超过 500% 视为填错:提示、不进存档、不进导入", () => {
    expect(marketErrors({ ...DEFAULT_MARKET, sigma: 5 })).toEqual([]); expect(marketErrors({ ...DEFAULT_MARKET, sigma: 5.01 })).toEqual(["波动率 σ 要填正数,不超过 500%"]);
    expect(sanitizeMarket({ ...DEFAULT_MARKET, sigma: 1e4 })).toEqual({ state: DEFAULT_MARKET, fixed: ["sigma"] });
  });
  it("只查点名的参数:这一页用不到的空着不拦,用得到的照样拦", () => {
    const blank = { ...DEFAULT_MARKET, sigma: NaN, notional: NaN };
    expect(marketErrors(blank, ["S", "rd", "rf"])).toEqual([]); expect(marketErrors(blank, PRICING)).toHaveLength(1); expect(marketErrors(blank)).toHaveLength(2);
  });
  it("清空输入框后刷新:NaN 存成 null,读回时换成默认值而不是崩页", () => {
    const saved = JSON.parse(JSON.stringify({ ...DEFAULT_MARKET, S: NaN, notional: NaN }));
    expect(saved.S).toBeNull();
    const { state, fixed } = sanitizeMarket(saved);
    expect(state).toEqual(DEFAULT_MARKET); expect(fixed).toEqual(["S", "notional"]);
  });
  it("旧版存档没有微笑报价:补上该货币对的初值,不算坏字段", () => {
    const { rr25: _a, bf25: _b, rr10: _c, bf10: _d, ...old } = defaultMarket("EURUSD");
    expect(sanitizeMarket(old)).toEqual({ state: defaultMarket("EURUSD"), fixed: [] });
  });
  it("坏字段逐个替换并点名,好字段保留;缺失的取该货币对的初值", () => {
    const { state, fixed } = sanitizeMarket({ pair: "EURUSD", S: "1.1", rd: 0.04, sigma: -0.1, T: 0 });
    expect(state).toEqual({ ...defaultMarket("EURUSD"), rd: 0.04 }); expect(fixed).toEqual(["S", "sigma", "T"]);
  });
  it("未知货币对退回默认;头寸簿导出文件里的 market 段也能导入;不是市场参数的 JSON 拒收", () => {
    expect(sanitizeMarket({ ...DEFAULT_MARKET, pair: "ABCDEF" }).fixed).toEqual(["pair"]);
    expect(parseMarketJson(JSON.stringify({ exportedAt: "x", market: { ...DEFAULT_MARKET, S: 7.1 }, positions: [] }))!.state.S).toBe(7.1);
    for (const bad of ["", "[]", "null", "3", "{\"a\":1}", "{bad"]) expect(parseMarketJson(bad)).toBeNull();
  });
});

describe("切换货币对", () => {
  it("利率跟着币种走:USDCNY 切到 EURUSD,美元利率从 rf 换到 rd,不会把人民币利率留给美元", () => {
    const cny = defaultMarket("USDCNY"), eur = switchPair(cny, "EURUSD", {});
    expect(eur.rd).toBe(cny.rf); expect(eur.S).toBe(1.08); expect(eur.sigma).not.toBe(cny.sigma);
  });
  it("来回切换能恢复自己改过的数;期限和名义不随货币对变", () => {
    const mine = { ...defaultMarket("USDCNY"), S: 7.1234, sigma: 0.061, T: 0.5, notional: 3e6 };
    const memory = remember({}, mine), jpy = { ...switchPair(mine, "USDJPY", memory), T: 1 };
    expect(jpy).toMatchObject({ pair: "USDJPY", S: 155, T: 1, notional: 3e6 });
    expect(switchPair(jpy, "USDCNY", remember(memory, jpy))).toEqual({ ...mine, T: 1 });
  });
  it("顶部改参数:换货币对时记住现在这一套,切回来恢复;同时给的别的字段也生效", () => {
    let box = patchMarket({ mkt: defaultMarket("USDCNY"), memory: {} }, { S: 7.1234, T: 0.5 });
    expect(box).toEqual({ mkt: { ...defaultMarket("USDCNY"), S: 7.1234, T: 0.5 }, memory: {} });
    box = patchMarket(box, { pair: "USDJPY", sigma: 0.12 }); expect(box.mkt).toEqual({ ...defaultMarket("USDJPY"), sigma: 0.12, T: 0.5 });
    box = patchMarket(box, { pair: "USDCNY" }); expect(box.mkt).toEqual({ ...defaultMarket("USDCNY"), S: 7.1234, T: 0.5 });
    expect(patchMarket(box, { pair: "USDJPY" }).mkt.sigma).toBe(0.12);
    // 没收录的货币对没有行情:名字不换,同时改的别的参数照改,记忆不动
    expect(isPair("USDCHF")).toBe(false); expect(patchMarket(box, { pair: "USDCHF", T: 1 })).toEqual({ mkt: { ...box.mkt, T: 1 }, memory: box.memory });
  });
  it("记忆里的坏值不会带回来", () => {
    expect(switchPair(DEFAULT_MARKET, "GBPUSD", { GBPUSD: { ...defaultMarket("GBPUSD"), S: NaN } }).S).toBe(1.27);
  });
  it("初值:利率按币种取,波动率和微笑报价是登记的百分数除以 100", () => {
    for (const c of PAIRS) {
      const m = defaultMarket(c.symbol), i = c.init; expect([m.S, m.rd, m.rf], c.symbol).toEqual([i.S, initRate(c.quote), initRate(c.base)]);
      expect([m.sigma, m.rr25, m.bf25, m.rr10, m.bf10].map((x) => +(x * 100).toFixed(10)), c.symbol).toEqual([i.atm, i.rr25, i.bf25, i.rr10, i.bf10]);
    }
    expect(smileNodes({ atm: 0.1, rr25: 0.01, bf25: 0.002, rr10: 0.02, bf10: 0.006 }).map((n) => `${n.label} ${n.xCallDelta}`)).toEqual(["10ΔC 0.1", "25ΔC 0.25", "ATM 0.5", "25ΔP 0.75", "10ΔP 0.9"]);
  });
  it("每个货币对的初值都能用:SABR 三点精确校准,行权价排序正确", () => {
    for (const c of PAIRS) for (const T of [0.02, 0.25, 1]) {
      const m = defaultMarket(c.symbol), F = fwd(m.S, m.rd, m.rf, T);
      const rows = smileStrikes({ atm: m.sigma, rr25: m.rr25, bf25: m.bf25, rr10: m.rr10, bf10: m.bf10 }, m.S, m.rd, m.rf, T, defaultDelta(c));
      const at = (l: string) => rows.find((r) => r.label === l)!;
      const ks = ["10ΔP", "25ΔP", "ATM", "25ΔC", "10ΔC"].map((l) => at(l).strike);
      expect([...ks].sort((a, b) => a - b), `${c.symbol} ${T}`).toEqual(ks);
      const [p, a, cc] = [at("25ΔP"), at("ATM"), at("25ΔC")];
      expect(calibrateSabr({ F, T, Katm: a.strike, sigAtm: a.sigma, Kp: p.strike, sigP: p.sigma, Kc: cc.strike, sigC: cc.sigma }).exact, `${c.symbol} ${T}`).toBe(true);
    }
  });
});

describe("数字显示", () => {
  it("小数位:够用就好,至多 3 位", () => expect([decimals(0.5), decimals(1), decimals(0.25), decimals(0.05), decimals(0.125), decimals(1 / 3), decimals(0.5, 2), decimals(5.5), decimals(0.1 + 0.2), decimals(0.501)]).toEqual([1, 1, 2, 2, 3, 3, 2, 1, 1, 3]));
  it("坏数显示为 —,舍入到零的负数不带负号", () => {
    for (const x of [NaN, Infinity, -Infinity]) { expect(fmt(x)).toBe("—"); expect(fmtPct(x)).toBe("—"); expect(fmtSigned(x)).toBe("—"); expect(plain(x, 2)).toBe(""); }
    expect(fmt(-1e-9, 4)).toBe("0.0000"); expect(fmtPct(-1e-9, 2)).toBe("0.00%"); expect(plain(-1e-9, 2)).toBe("0.00");
    expect(fmt(1234567.891, 1)).toBe("1,234,567.9"); expect(fmt(-0.05, 2)).toBe("-0.05");
    expect([fmtPct(0.1234, 2), fmtPct(-0.055), fmtPct(1, 0)]).toEqual(["12.34%", "-5.500%", "100%"]);
    expect(fmtSigned(12, 1)).toBe("+12.0"); expect(fmtSigned(-12, 1)).toBe("-12.0"); expect(fmtSigned(-0.001, 1)).toBe("0.0"); expect(fmtSigned(0)).toBe("0");
  });
});
