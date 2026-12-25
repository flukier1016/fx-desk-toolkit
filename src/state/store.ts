/** localStorage 读写:禁用、写满、内容损坏时都安静退回默认值,不让页面打不开 */
export function load<T>(key: string, parse: (raw: unknown) => T | null, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (parse(JSON.parse(raw)) ?? fallback);
  } catch { return fallback; }
}
export function save(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 满或被禁用 */ }
}
/** 不带引号的纯字符串(主题、当前工具:沿用旧版的存法) */
export const loadText = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
export function saveText(key: string, value: string): void { try { localStorage.setItem(key, value); } catch { /* 同上 */ } }

/** 字段校验小工具 */
export const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
export const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
export const oneOf = <T extends string>(x: unknown, options: readonly T[]): T | null => options.find((o) => o === x) ?? null;
