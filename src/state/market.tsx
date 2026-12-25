/** L3 · 全局市场状态:一处改参数,所有工具联动;localStorage 持久化;支持导出/导入 JSON */
import { useEffect, useState, type ReactNode } from "react";
import {
  DEFAULT_MARKET, defaultMarket, parseMarketJson, remember, sanitizeMarket, switchPair, type MarketState, type PairMemory,
} from "../lib/marketState";
import { isRecord, load, save } from "./store";
import { MarketContext } from "./useMarket";

const KEY = "fx-market-v1", KEY_PAIRS = "fx-market-pairs-v1";

export function MarketProvider({ children }: { children: ReactNode }) {
  const [st, set] = useState(() => ({
    mkt: load(KEY, (raw) => sanitizeMarket(raw).state, DEFAULT_MARKET),
    memory: load<PairMemory>(KEY_PAIRS, (raw) => (isRecord(raw) ? (raw as PairMemory) : null), {}), // 坏值在 switchPair 里清洗
  }));
  useEffect(() => { save(KEY, st.mkt); save(KEY_PAIRS, st.memory); }, [st]);

  const setMkt = (patch: Partial<MarketState>) => set(({ mkt, memory }) => {
    if (!patch.pair || patch.pair === mkt.pair) return { mkt: { ...mkt, ...patch }, memory };
    const kept = remember(memory, mkt);
    return { mkt: { ...switchPair(mkt, patch.pair, kept), ...patch }, memory: kept };
  });
  const reset = () => set(({ mkt, memory }) => ({ mkt: defaultMarket(mkt.pair), memory }));
  const exportJson = () => JSON.stringify(st.mkt, null, 2);
  const importJson = (s: string) => {
    const r = parseMarketJson(s);
    if (r) set(({ mkt, memory }) => ({ mkt: r.state, memory: remember(memory, mkt) }));
    return r && r.fixed;
  };
  return <MarketContext.Provider value={{ mkt: st.mkt, setMkt, reset, exportJson, importJson }}>{children}</MarketContext.Provider>;
}
