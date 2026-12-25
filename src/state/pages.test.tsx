/** 每一页都直接渲染成 HTML 看一遍,不用浏览器:页面崩掉、把 NaN 写到屏幕上、默认值一打开就报错、旧存档读不出来,这里就能拦住。
 *  只看首次渲染,点按和输入不在范围内 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MarketBar from "../components/MarketBar";
import { MarketProvider } from "./market";
import { MarketContext } from "./useMarket";
import { PAIRS } from "../lib/conventions";
import { defaultMarket, type MarketState } from "../lib/marketState";

const mem = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
beforeEach(() => mem.clear());
const put = (key: string, value: unknown) => mem.set(key, JSON.stringify(value));

const tools = Object.entries(import.meta.glob<{ default: ComponentType }>("../tools/*.tsx", { eager: true })).map(([path, m]) => ({ name: path.replace(/.*\/|\.tsx$/g, ""), C: m.default }));
const pages = [{ name: "MarketBar", C: MarketBar }, ...tools];
const show = (name: string) => { const { C } = pages.find((p) => p.name === name)!; return renderToStaticMarkup(<MarketProvider><C /></MarketProvider>); };
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
/** 标签文字是 label 的那个数字框里的值 */
const field = (html: string, label: string) => new RegExp(`${label}</span>.*?<input[^>]*? value="([^"]*)"`).exec(html)?.[1];
/** 坏数,连同图里的坐标 */
const bad = (html: string): string[] => html.match(/.{0,40}(?:NaN|Infinity|undefined|\[object)/g) ?? [];
const alerts = (html: string) => [...html.matchAll(/role="alert"[^>]*>(.*?)<\/ul>/g)].map((m) => text(m[1]));
/** 每一页的毛病,前面写明是哪种情形、哪一页 */
const sweep = (label: string, find: (html: string) => string[], html = show) => pages.flatMap(({ name }) => find(html(name)).map((w) => `${label} ${name}: ${w}`));

describe("行情", () => {
  it("每个货币对的默认值,从一天到五年:不报错,没有坏数", () => {
    expect(tools.length).toBe(19);
    expect(PAIRS.flatMap(({ symbol }) => [1 / 365, 0.25, 1, 5].flatMap((T) => {
      put("fx-market-v1", { ...defaultMarket(symbol), T });
      return sweep(`${symbol} ${T.toFixed(3)} 年`, (html) => [...bad(html), ...alerts(html)]);
    }))).toEqual([]);
  });

  it("极端但合法的行情:没有坏数", () => {
    const odd: [string, Partial<MarketState>][] = [
      ["USDHKD", { rd: 0.015, rf: 0.043, sigma: 0.011, T: 1 }], ["EURUSD", { rd: -0.005, rf: -0.0075, T: 1 }], ["USDJPY", { sigma: 0.45, T: 2 }], ["USDCNH", { rd: 0.09, rf: 0.01, sigma: 0.03, T: 2 }],
      ["USDCNY", { sigma: 5, T: 5 }], ["USDCNY", { rr25: 0.05, bf25: 0.02 }], ["CUSTOM", { S: 1e-4 }], ["CUSTOM", { S: 1e5 }],
    ];
    expect(odd.flatMap(([pair, patch]) => { put("fx-market-v1", { ...defaultMarket(pair), ...patch }); return sweep(`${pair} ${JSON.stringify(patch)}`, bad); })).toEqual([]);
  });

  it("正填到一半:顶部有一项清空、为零或为负时,每一页照样打得开,没有坏数", () => {
    const keys = ["S", "rd", "rf", "sigma", "T", "notional", "rr25", "bf25"] as const;
    const found = keys.flatMap((k) => [NaN, 0, -1].flatMap((x) => {
      const ctx = { mkt: { ...defaultMarket("USDCNY"), [k]: x }, setMkt: () => {}, reset: () => {}, exportJson: () => "", importJson: () => null }; // 从存档读会把坏值换掉,所以直接给
      return sweep(`${k} = ${x}`, bad, (name) => { const { C } = pages.find((p) => p.name === name)!; return renderToStaticMarkup(<MarketContext.Provider value={ctx}><C /></MarketContext.Provider>); });
    }));
    expect(found).toEqual([]);
  });
});

describe("存档", () => {
  it("第一版留下的存档都读得出来", () => {
    put("fx-market-v1", { pair: "EURUSD", S: 1.1, rd: 0.04, rf: 0.02, sigma: 0.08, T: 0.5, notional: 2_000_000 });
    put("fx-book-v1", [{ id: "a", ts: 1, side: "buy", cp: "call", K: 1.12, sigma: 0.08, notional: 1_000_000, note: "旧头寸甲" }, { id: "b", ts: 2, side: "sell", cp: "put", K: 7.1, sigma: 0.05, notional: 3_000_000, note: "旧头寸乙" }]); // 没记货币对和到期日
    put("fx-strategy-legs-v1", [{ cp: "call", K: 1.12, qty: 2, sigmaPct: 8.2, label: "买 Call @ATM" }, { cp: "put", K: 1.05, qty: -1, sigmaPct: 8.6 }]);
    put("fx-barrier-v2", { cp: "put", ud: "up", io: "in", K: 150, B: 160, mon: "discrete", mObs: 21 }); // K、B 可能是别的货币对的,不认
    put("fx-scenario-ladder-v1", { cp: "put", metric: "vegaPct", spotStepPct: 0.75, spotN: 7, volStepPts: 1, volN: 3 });
    put("eod-draft", { date: "2026-07-02", done: "旧草稿", observe: "", output: "", plan: "", ask: "" });

    const book = text(show("PositionBook"));
    expect(book).toContain("EURUSD 合计(1 笔)"); expect(book).toContain("旧头寸甲"); expect(book).toContain("旧头寸乙"); expect(book).toContain("切到该货币对才估值");
    const legs = show("StrategyBuilder"); expect([field(legs, "行权价"), field(legs, "σ %")]).toEqual(["1.12", "8.2"]); expect(legs.match(/value="8.6"/g)).toHaveLength(1);
    const barrier = show("BarrierPricer"); expect(text(barrier)).toContain("Up-and-In Put"); expect([field(barrier, "行权价 K"), field(barrier, "障碍 B")]).toEqual(["1.1", "1.133"]); expect(barrier).toContain('value="21"');
    const grid = show("ScenarioLadder"); expect(text(grid)).toContain("+0.75%"); expect(alerts(grid)).toEqual([]);
    expect(text(show("EODSummary"))).toContain("旧草稿");
  });

  it("障碍页:没动过的价位按现在的即期取,自己填过的照旧,填错了边就不给价", () => {
    put("fx-market-v1", { ...defaultMarket("USDCNY"), S: 6.9 });
    const saved = { pair: "USDCNY", cp: "call", ud: "down", io: "out", mon: "continuous", mObs: 63, K: null, B: null, rebate: 0 }, at = () => { const h = show("BarrierPricer"); return [field(h, "行权价 K"), field(h, "障碍 B")]; };
    put("fx-barrier-v3", saved); expect(at()).toEqual(["6.9", "6.693"]);
    put("fx-barrier-v3", { ...saved, K: 7.1, B: 6.5 }); expect(at()).toEqual(["7.1", "6.5"]);
    put("fx-barrier-v3", { ...saved, pair: "USDJPY", K: 150, B: 140 }); expect(at()).toEqual(["6.9", "6.693"]); // 别的货币对的不拿来用
    put("fx-barrier-v3", { ...saved, B: 7.5 }); const html = show("BarrierPricer"); expect(alerts(html)).toEqual(["向下障碍要低于即期,否则合约起始就已触碰"]); expect(text(html)).toContain("期权价 CNY / 1 USD —"); // 说明原因,不给数
  });

  it("存档坏成什么样,每一页都打得开,没有坏数", () => {
    const keys = [...new Set(Object.values(import.meta.glob<string>(["../tools/*.tsx", "./*.ts", "./*.tsx", "!./*.test.*"], { eager: true, query: "?raw", import: "default" })).flatMap((src) => src.match(/(?<=")(?:fx-[\w-]+|eod-draft)(?=")/g) ?? []))];
    expect(keys.length).toBeGreaterThan(12);
    // 结构对、类型不对的:数字的位置放了字符串、对象或 null
    const wrong = { pair: 5, S: "7.2", K: {}, stepPct: {}, spotStepPct: "x", n: null, vol: 3, metric: 3, date: 5, done: 5, plan: {}, vols: { USDCNY: { "1M": "x" } }, weekend: "x", events: [{ iso: 3 }, { iso: "x", weight: {} }], forms: { CNY: { S: "x", side: 1 } }, levels: { "USDCNY|buy": { K: "x" } }, quotes: { EURUSD: { bid: "x" } } };
    const junk = ["{", "null", "3", '"x"', "[]", "{}", "[null,3,{}]", ...[[{ cp: "call", K: {}, qty: "x" }], { "1M": {}, "3M": "x" }].map((x) => JSON.stringify({ ...wrong, USDCNY: x }))];
    expect(junk.flatMap((raw) => { for (const k of keys) mem.set(k, raw); return sweep(raw, bad); })).toEqual([]);
  });
});
