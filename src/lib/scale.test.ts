import { describe, it, expect } from "vitest";
import { niceTicks, paddedRange, layoutLabels, textWidth } from "./scale";

describe("图表刻度", () => {
  it("刻度落在区间内、等距、个数接近期望;跨零时含 0", () => {
    for (const [lo, hi] of [[6.12, 8.28], [-0.0615, 1.0871], [0, 1], [-430, -12], [149.2, 160.8], [1e-7, 9e-7]]) {
      const t = niceTicks(lo, hi, 5);
      expect(t.length).toBeGreaterThanOrEqual(3); expect(t.length).toBeLessThanOrEqual(7);
      expect(t[0]).toBeGreaterThanOrEqual(lo - 1e-9 * (hi - lo)); expect(t[t.length - 1]).toBeLessThanOrEqual(hi + 1e-9 * (hi - lo));
      for (let i = 2; i < t.length; i++) expect((t[i] - t[i - 1]) / (t[1] - t[0])).toBeCloseTo(1, 9);
      if (lo < 0 && hi > 0) expect(t).toContain(0);
    }
  });
  it("退化区间不死循环也不给 NaN", () => {
    expect(niceTicks(1, 1)).toEqual([1]); expect(niceTicks(NaN, 1)).toEqual([]); expect(niceTicks(0, Infinity)).toEqual([0]);
    expect(paddedRange([])).toEqual([0, 1]); expect(paddedRange([NaN, 3, 3])).toEqual([3 - 0.15 - 0.024, 3 + 0.15 + 0.024].map((x) => expect.closeTo(x, 9)));
    expect(paddedRange([2, 4], 0, 0)).toEqual([0, 4]);
  });
  it("标签排布:同一行互不重叠,且不超出左右边界", () => {
    const items = [{ x: 5, text: "K 7.2000" }, { x: 8, text: "S 7.2100" }, { x: 12, text: "现价" }, { x: 298, text: "很长的标签 7.8000" }];
    const pos = layoutLabels(items, 11, 0, 300);
    items.forEach((a, i) => {
      const wa = textWidth(a.text, 11);
      expect(pos[i].cx - wa / 2).toBeGreaterThanOrEqual(-1e-9); expect(pos[i].cx + wa / 2).toBeLessThanOrEqual(300 + 1e-9);
      items.forEach((b, j) => { if (i < j && pos[i].row === pos[j].row) expect(Math.abs(pos[i].cx - pos[j].cx)).toBeGreaterThanOrEqual((wa + textWidth(b.text, 11)) / 2 - 1e-9); });
    });
  });
});
