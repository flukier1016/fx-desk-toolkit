/** 数字显示:NaN 和 Infinity 一律显示“—”,不让坏数看起来像行情;舍入后为零的负数不带负号 */
export const fmt = (x: number, d = 4): string =>
  !Number.isFinite(x) ? "—" : unsignZero(x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
export const fmtPct = (x: number, d = 3): string => (!Number.isFinite(x) ? "—" : unsignZero((x * 100).toFixed(d)) + "%");
/** 带正负号,舍入后为零不带号 */
export const fmtSigned = (x: number, d = 0): string => {
  const s = fmt(x, d);
  return s === "—" || s.startsWith("-") || /^0(\.0+)?$/.test(s) ? s : `+${s}`;
};
const unsignZero = (s: string) => (/^-0(\.0+)?$/.test(s) ? s.slice(1) : s);

/** 复制到 Excel 用的纯数字:无千分位,坏数留空 */
export const plain = (x: number, d: number): string => (Number.isFinite(x) ? unsignZero(x.toFixed(d)) : "");
export const toTsv = (rows: (string | number)[][]): string => rows.map((r) => r.join("\t")).join("\n");
