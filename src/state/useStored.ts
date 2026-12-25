/** L3 · 存在本机的记录(头寸、报价、草稿)在几个标签页之间保持一致。
 *  不跟着更新的话,这一页下次保存时,会用自己手里的旧内容盖掉别的标签页刚记的。
 *  市场参数和各页的设置不走这里:两个标签页开着比较时,本来就要各用各的 */
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { save } from "./store";

/** 别的标签页改了这份存档,就调用 reload */
export function useOtherTab(key: string, reload: () => void): void {
  const latest = useRef(reload);
  useEffect(() => { latest.current = reload; });
  useEffect(() => {
    const h = (e: StorageEvent) => { if (e.key === key || e.key === null) latest.current(); }; // key 为空:那边把存储整个清掉了
    window.addEventListener("storage", h);
    return () => window.removeEventListener("storage", h);
  }, [key]);
}

/** 和 useState 一样用,改了就存。从别的标签页读来的不回写:那边可能正填到一半,回写会把半截的格子改掉 */
export function useStored<T>(key: string, read: () => T, init: T | (() => T) = read): [T, Dispatch<SetStateAction<T>>] {
  const [st, set] = useState(init), theirs = useRef<T | null>(null);
  useEffect(() => { if (st !== theirs.current) save(key, st); }, [key, st]);
  useOtherTab(key, () => { const got = read(); theirs.current = got; set(() => got); });
  return [st, set];
}
