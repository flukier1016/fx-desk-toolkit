/** 本地存档:读不懂的内容要留底,不能被随后的自动保存盖掉 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isRecord, load, loadText, num, numRows, save } from "./store";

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
  it("浏览器禁用存储时不抛异常", () => {
    const deny = () => { throw new Error("SecurityError"); };
    vi.stubGlobal("localStorage", { getItem: deny, setItem: deny });
    expect(load("k", parse, 7)).toBe(7); expect(loadText("k")).toBeNull(); expect(() => save("k", 1)).not.toThrow();
  });
});
