/** 本地存档:读不懂的内容要留底,不能被随后的自动保存盖掉 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOK_KEY, loadBook } from "./bookStore";
import { isRecord, load, loadText, num, numRows, save } from "./store";
import { keepFor, recall } from "./useMarket";

const mem = new Map<string, string>();
beforeEach(() => { mem.clear(); vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) }); });
afterEach(() => vi.unstubAllGlobals());
const parse = (r: unknown) => (isRecord(r) && typeof r.x === "number" ? r.x : null);

describe("本地存档", () => {
  it("没有存档给默认值,不算损坏", () => {
    const bad = vi.fn();
    expect(load("k", parse, 7, bad)).toBe(7);
    expect(bad).not.toHaveBeenCalled(); expect(mem.has("k.bak")).toBe(false);
  });
  it("写进去能读回来", () => { save("k", { x: 3 }); expect(load("k", parse, 7)).toBe(3); expect(mem.has("k.bak")).toBe(false); });
  it.each(["{坏的 JSON", "[]", '{"x":"3"}', "null", ""])("读不懂的存档 %j:给默认值、原文留底、告诉调用方", (raw) => {
    const bad = vi.fn();
    mem.set("k", raw);
    expect(load("k", parse, 7, bad)).toBe(7);
    save("k", { x: 7 }); // 页面随后会自动保存默认值
    expect(mem.get("k.bak")).toBe(raw); expect(bad).toHaveBeenCalledTimes(1);
  });
  it("存的是 false 或 0 也算读懂了,不当成损坏", () => { mem.set("k", "false"); expect(load("k", (r) => (typeof r === "boolean" ? r : null), true)).toBe(false); expect(mem.has("k.bak")).toBe(false); });
  it("字段校验:数组不是记录,无穷不是数", () => { expect([isRecord([]), isRecord(null), isRecord({})]).toEqual([false, false, true]); expect([num(Infinity), num(NaN), num("3"), num(0)]).toEqual([null, null, null, 0]); });
  it("清空的格子存成 null,读回 NaN;不是记录的行丢掉", () => expect(numRows(JSON.parse(JSON.stringify({ a: { x: 1, y: NaN }, b: 3 })), ["x", "y"])).toEqual({ a: { x: 1, y: NaN } }));
  it("头寸存档里有几笔读不懂:读得懂的照常载入,原文留底并通知;全都读得懂就不留底", () => {
    const bad = vi.fn(), m = { pair: "USDCNY", S: 7.2 }, good = { id: "a", ts: 0, pair: "USDCNY", side: "buy", cp: "call", K: 7.25, sigma: 0.06, notional: 1e6, note: "", expiry: "2027-03-25" };
    save(BOOK_KEY, [good]); expect(loadBook(m, bad).map((p) => p.id)).toEqual(["a"]); expect(bad).not.toHaveBeenCalled(); expect(mem.has(`${BOOK_KEY}.bak`)).toBe(false);
    const raw = JSON.stringify([good, { ...good, id: "b", K: null }]); mem.set(BOOK_KEY, raw);
    const got = loadBook(m, bad); save(BOOK_KEY, got); // 页面随后会自动保存
    expect(got.map((p) => p.id)).toEqual(["a"]); expect(bad.mock.calls).toEqual([[1]]); expect(mem.get(`${BOOK_KEY}.bak`)).toBe(raw);
    save(BOOK_KEY, [good, { ...good, id: "b", K: null }, 3]); loadBook(m, bad); expect(bad).toHaveBeenLastCalledWith(2); // 说得出有几笔
  });
  it("头寸存档不是列表:当成空簿,原文留底并通知", () => {
    const bad = vi.fn(); mem.set(BOOK_KEY, '{"x":1}');
    expect(loadBook({ pair: "USDCNY", S: 7.2 }, bad)).toEqual([]); expect(bad.mock.calls).toEqual([[0]]); expect(mem.get(`${BOOK_KEY}.bak`)).toBe('{"x":1}');
  });
  it("分货币对的参数:改一个,别的货币对那一份还在", () => expect(keepFor({ USDCNY: 7.25, USDJPY: 150 }, "USDJPY", 155)).toEqual({ USDCNY: 7.25, USDJPY: 155 }));
  it("切走再回来:自己填的原样留着(清空也算);没动过的,离开期间即期没变才留着", () => {
    expect(recall({ v: 7.05, S: 7.2, own: true }, 7.5)).toBe(7.05); expect(recall({ v: NaN, S: 7.2, own: true }, 7.5)).toBeNaN();
    expect(recall({ v: 7.2, S: 7.2 }, 7.2)).toBe(7.2); expect(recall({ v: 7.2, S: 7.2 }, 7.5)).toBeUndefined(); expect(recall(undefined, 7.2)).toBeUndefined();
  });
  it("浏览器禁用存储时不抛异常", () => {
    const deny = () => { throw new Error("SecurityError"); };
    vi.stubGlobal("localStorage", { getItem: deny, setItem: deny });
    expect(load("k", parse, 7)).toBe(7); expect(loadText("k")).toBeNull(); expect(() => save("k", 1)).not.toThrow();
  });
});
