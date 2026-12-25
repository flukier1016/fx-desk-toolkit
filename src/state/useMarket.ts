/** L3 · 读写全局市场状态的 hooks(Provider 在 market.tsx) */
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { MarketState } from "../lib/marketState";

export interface MarketCtx {
  mkt: MarketState;
  setMkt: (patch: Partial<MarketState>) => void;
  reset: () => void;
  exportJson: () => string;
  /** 成功返回被替换的坏字段名(通常为空);完全不可用返回 null */
  importJson: (s: string) => string[] | null;
}
export const MarketContext = createContext<MarketCtx | null>(null);

export function useMarket(): MarketCtx {
  const c = useContext(MarketContext);
  if (!c) throw new Error("useMarket 必须在 <MarketProvider> 内使用");
  return c;
}

/** 各页的输入,按“页面.字段”记在内存里:切到别的工具再回来,和没离开过一样;刷新页面才回到默认 */
const pages = new Map<string, unknown>();
/** 和 useState 一样用,切走再回来还在 */
export function useKept<T>(key: string, init: T): [T, (v: T) => void] {
  const [v, set] = useState<T>(() => (pages.has(key) ? (pages.get(key) as T) : init));
  return [v, useCallback((x) => { pages.set(key, x); set(() => x); }, [key])];
}

/** S:最后一次显示时的即期;own:使用者自己填过 */
export interface Slot { v: number; S: number; own?: boolean }
/** 回到这一页时用什么数:自己填过的原样留着;没动过的默认值,离开期间即期变了就按新行情重新取 */
export const recall = (slot: Slot | undefined, S: number): number | undefined => (slot && (slot.own || slot.S === S) ? slot.v : undefined);
/** 只改一个货币对的那一份,别的不动 */
export const keepFor = (memo: Record<string, number>, at: string, x: number): Record<string, number> => ({ ...memo, [at]: x });
/** 量纲跟着货币对走的本地参数(行权价、障碍…):每个货币对各记一份,第一次用到时按该货币对的即期取初值。
 *  共用一份的话,USDCNY 的 K=7.25 会被拿去和 USDJPY 的 S=155 一起定价。
 *  filed 是该货币对存档里的值(没有就是 null);第三个返回值说明这个数是不是使用者自己填的,要存档的只有这种 */
export function usePairParam(key: string, init: (m: MarketState) => number, filed: number | null = null): [number, (v: number) => void, boolean] {
  const { mkt } = useMarket(), at = `${key}.${mkt.pair}`, slot = () => pages.get(at) as Slot | undefined;
  const first = () => recall(slot(), mkt.S) ?? filed ?? init(mkt);
  const [memo, set] = useState<Record<string, number>>(() => ({ [at]: first() }));
  const seen = at in memo, v = seen ? memo[at] : first();
  if (!seen) set(keepFor(memo, at, v)); // 渲染期补上,React 会立即以新值重渲染
  useEffect(() => { pages.set(at, { ...slot(), v, S: mkt.S }); });
  return [v, (x) => { pages.set(at, { v: x, S: mkt.S, own: true }); set((m) => keepFor(m, at, x)); }, slot()?.own ?? filed !== null];
}
