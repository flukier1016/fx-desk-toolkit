/** L2 · 交叉汇率:由两组共用一个中间货币的双边报价,合成第三组的买卖价;与直接报价比较找三角套利;隐含相关性 */

export interface TwoWay { base: string; quote: string; bid: number; ask: number; }

/** 卖出 1 单位 from 能换到多少另一种货币:持有左边货币按 bid 卖,持有右边货币按 ask 买左边 */
const sell = (q: TwoWay, from: string): number => (from === q.base ? q.bid : 1 / q.ask);
const other = (q: TwoWay, ccy: string): string => (ccy === q.base ? q.quote : q.base);

export interface Cross { base: string; quote: string; via: string; bid: number; ask: number; signs: [1 | -1, 1 | -1]; }

/** 两条腿的方向:base 在 a 的左边、quote 在 b 的右边时为正。只看货币在哪一边,与报价填没填无关 */
export const crossSigns = (a: { base: string }, b: { quote: string }, base: string, quote: string): [1 | -1, 1 | -1] => [a.base === base ? 1 : -1, b.quote === quote ? 1 : -1];
/** 合成公式的文字写法 */
export const crossFormula = ([s1, s2]: [number, number], a: string, b: string): string =>
  s1 === s2 ? (s1 > 0 ? `${a} × ${b}` : `1 ÷ (${a} × ${b})`) : s1 > 0 ? `${a} ÷ ${b}` : `${b} ÷ ${a}`;

/** a 含 base、b 含 quote,且两者共用中间货币;否则返回 null。
 *  signs:ln(cross) = s1·ln(a) + s2·ln(b),a、b 按各自的报价方向 */
export function crossRate(a: TwoWay, b: TwoWay, base: string, quote: string): Cross | null {
  if (base === quote || ![a.base, a.quote].includes(base) || ![b.base, b.quote].includes(quote)) return null;
  const via = other(a, base);
  if (via !== other(b, quote) || via === base || via === quote) return null;
  return { base, quote, via, bid: sell(a, base) * sell(b, via), ask: 1 / (sell(b, quote) * sell(a, via)), signs: crossSigns(a, b, base, quote) };
}

/** 三角套利:每 1 单位 base 的利润(以 quote 计)。两个方向至多一个为正;都不为正表示没有机会 */
export function triangular(cross: { bid: number; ask: number }, direct: { bid: number; ask: number }): { dir: "buy-direct" | "sell-direct" | null; profit: number } {
  const buy = cross.bid - direct.ask, sellD = direct.bid - cross.ask;
  return buy > 0 ? { dir: "buy-direct", profit: buy } : sellD > 0 ? { dir: "sell-direct", profit: sellD } : { dir: null, profit: Math.max(buy, sellD) };
}

/** 交叉盘波动率:ρ 是 a、b 按各自报价方向的对数收益相关系数 */
export const crossVol = ([s1, s2]: [number, number], v1: number, v2: number, rho: number): number =>
  Math.sqrt(Math.max(0, v1 * v1 + v2 * v2 + 2 * s1 * s2 * rho * v1 * v2));
/** 三个波动率隐含的相关系数;绝对值大于 1 说明三者不相容(三角不等式不成立) */
export const impliedCorr = ([s1, s2]: [number, number], v1: number, v2: number, vx: number): number =>
  (s1 * s2 * (vx * vx - v1 * v1 - v2 * v2)) / (2 * v1 * v2);
