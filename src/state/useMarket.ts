/** L3 · 读写全局市场状态的 hooks(Provider 在 market.tsx) */
import { createContext, useContext, useState } from "react";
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

/** 只改一个货币对的那一份,别的不动 */
export const keepFor = (memo: Record<string, number>, pair: string, x: number): Record<string, number> => ({ ...memo, [pair]: x });
/** 量纲跟着货币对走的本地参数(行权价、障碍…):每个货币对各记一份,第一次用到时按该货币对的即期取初值。
 *  共用一份的话,USDCNY 的 K=7.25 会被拿去和 USDJPY 的 S=155 一起定价 */
export function usePairParam(init: (m: MarketState) => number): [number, (v: number) => void] {
  const { mkt } = useMarket();
  const [memo, set] = useState<Record<string, number>>(() => ({ [mkt.pair]: init(mkt) }));
  const seen = mkt.pair in memo, v = seen ? memo[mkt.pair] : init(mkt);
  if (!seen) set(keepFor(memo, mkt.pair, v)); // 渲染期补上,React 会立即以新值重渲染
  return [v, (x) => set((m) => keepFor(m, mkt.pair, x))];
}
