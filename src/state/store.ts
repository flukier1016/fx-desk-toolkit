/** localStorage 读写:禁用、写满、内容损坏时都退回默认值,不让页面打不开。
 *  存档读不懂时,原文先抄到“键名.bak”,免得随后的自动保存把它盖掉;需要告诉使用者就传 onBad */
export function load<T>(key: string, parse: (raw: unknown) => T | null, fallback: T, onBad?: () => void): T {
  const raw = loadText(key);
  if (raw === null) return fallback;
  let got: T | null = null;
  try { got = parse(JSON.parse(raw)); } catch { /* 当作读不懂 */ }
  if (got !== null) return got;
  saveText(`${key}.bak`, raw);
  onBad?.();
  return fallback;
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
/** 形如 { 键: { a: 数, b: 数 } } 的存档:字段不是数字(清空的格子存成 null)读成 NaN */
export const numRows = <K extends string>(x: unknown, keys: readonly K[]): Record<string, Record<K, number>> => !isRecord(x) ? {} :
  Object.fromEntries(Object.entries(x).flatMap(([k, v]) => (isRecord(v) ? [[k, Object.fromEntries(keys.map((f) => [f, num(v[f]) ?? NaN])) as Record<K, number>]] : [])));
