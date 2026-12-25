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

/** 量纲跟着货币对走的本地参数(行权价、障碍…):换货币对时按新即期重取初值,
 *  否则 USDCNY 的 K=7.25 会被拿去和 USDJPY 的 S=155 一起定价 */
export function usePairParam(init: (m: MarketState) => number): [number, (v: number) => void] {
  const { mkt } = useMarket();
  const [st, set] = useState(() => ({ pair: mkt.pair, v: init(mkt) }));
  if (st.pair !== mkt.pair) set({ pair: mkt.pair, v: init(mkt) }); // 渲染期调整,React 会立即以新值重渲染
  return [st.pair === mkt.pair ? st.v : init(mkt), (v) => set({ pair: mkt.pair, v })];
}
