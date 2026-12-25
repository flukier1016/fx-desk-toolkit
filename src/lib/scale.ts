/** 图表刻度与标签排布(纯函数) */

/** 1/2/2.5/5×10ⁿ 的整齐刻度,全部落在 [lo, hi] 内 */
export function niceTicks(lo: number, hi: number, count = 5): number[] {
  const span = hi - lo;
  if (!(span > 0) || !Number.isFinite(span)) return Number.isFinite(lo) ? [lo] : [];
  const raw = span / Math.max(count, 1), mag = 10 ** Math.floor(Math.log10(raw));
  const step = mag * ([1, 2, 2.5, 5].find((m) => m * mag >= raw * (1 - 1e-9)) ?? 10);
  const out: number[] = [];
  for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + 1e-9 * step; i++) out.push(i === 0 ? 0 : i * step);
  return out;
}

/** 数据范围加边距;全部相等时给一个可画的非零区间 */
export function paddedRange(values: number[], pad = 0.08, include?: number): [number, number] {
  const v = values.filter(Number.isFinite);
  if (include !== undefined) v.push(include);
  if (v.length === 0) return [0, 1];
  let lo = Math.min(...v), hi = Math.max(...v);
  if (hi - lo <= Math.max(Math.abs(hi), Math.abs(lo)) * 1e-9) { const d = Math.abs(hi) * 0.05 || 1; lo -= d; hi += d; }
  const m = (hi - lo) * pad;
  return [lo - m, hi + m];
}

/** 文字宽度估计(汉字按全宽,其余按 0.6 宽) */
export const textWidth = (s: string, size: number): number =>
  [...s].reduce((w, c) => w + (c.charCodeAt(0) > 0x2e80 ? 1 : 0.6), 0) * size;

/** 把一排标签分到若干行,同一行里互不重叠;返回各标签夹在 [x0, x1] 内的中心与行号(顺序同输入) */
export function layoutLabels(items: { x: number; text: string }[], size: number, x0: number, x1: number): { cx: number; row: number }[] {
  const ends: number[] = [], out: { cx: number; row: number }[] = new Array(items.length);
  items.map((it, i) => ({ ...it, i })).sort((a, b) => a.x - b.x).forEach(({ x, text, i }) => {
    const w = textWidth(text, size), cx = Math.max(x0 + w / 2, Math.min(x1 - w / 2, x));
    let row = ends.findIndex((e) => e <= cx - w / 2);
    if (row < 0) row = ends.length;
    ends[row] = cx + w / 2 + 6;
    out[i] = { cx, row };
  });
  return out;
}
