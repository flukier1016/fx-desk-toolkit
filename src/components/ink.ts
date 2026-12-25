/** 图表颜色:只取主题令牌,换主题时自动跟着变 */
export type Color = "gold" | "steel" | "forest" | "crimson" | "plum" | "cloud" | "slate2";
export const ink = (c: Color): string => `var(--color-${c})`;
