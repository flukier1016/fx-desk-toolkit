/** ATM 期限结构的存档与取数:期限结构页读写,风险阶梯页只读 */
import { FWD_TENORS, optionDates, type PairCal } from "../lib/calendar";
import { addDays, isWeekend, parseIso } from "../lib/dates";
import type { VolNode } from "../lib/volterm";
import { isRecord, load, num } from "./store";

/** 报价的标准期限 */
export const TEN = FWD_TENORS.filter((t) => ["1W", "2W", "1M", "2M", "3M", "6M", "9M", "1Y"].includes(t.label));
/** 没填报价时的示例形状:相对顶部 σ 的倍数 */
const SHAPE: Record<string, number> = { "1W": 0.9, "2W": 0.93, "1M": 0.96, "2M": 0.98, "3M": 1, "6M": 1.04, "9M": 1.06, "1Y": 1.08 };
export interface Ev { iso: string; weight: number }
export interface Saved { vols: Record<string, Record<string, number>>; weekend: number; events: Ev[] }
export const KEY = "fx-volterm-v1";
const parse = (r: unknown): Saved | null => !isRecord(r) ? null : {
  vols: isRecord(r.vols) ? Object.fromEntries(Object.entries(r.vols).flatMap(([p, v]) => (isRecord(v) ? [[p, Object.fromEntries(Object.entries(v).filter(([, x]) => num(x) !== null)) as Record<string, number>]] : []))) : {},
  weekend: num(r.weekend) ?? 0.3,
  events: Array.isArray(r.events) ? r.events.flatMap((e) => (isRecord(e) && typeof e.iso === "string" && num(e.weight) !== null ? [{ iso: e.iso, weight: e.weight as number }] : [])).slice(0, 6) : [],
};
export const loadVolTerm = (): Saved => load(KEY, parse, { vols: {}, weekend: 0.3, events: [] });
/** 该期限的 σ(%):填过用填的,没填按示例形状 */
export const sampleVol = (sigma: number, label: string): number => +(sigma * 100 * SHAPE[label]).toFixed(2);
export const quotedVol = (st: Saved, pair: string, sigma: number, label: string): number => { const x = st.vols[pair]?.[label]; return x > 0 ? x : sampleVol(sigma, label); };
export const workday = (d: number): number => { while (isWeekend(d)) d = addDays(d, 1); return d; };
export const pillars = (st: Saved, pair: string, sigma: number, asof: number, cal: PairCal): VolNode[] =>
  Number.isFinite(asof) && !isWeekend(asof) ? TEN.map((t) => ({ label: t.label, day: optionDates(asof, t, cal).expiry, vol: quotedVol(st, pair, sigma, t.label) / 100 })) : [];
export const validEvents = (st: Saved): Ev[] => st.events.filter((e) => Number.isFinite(parseIso(e.iso)) && e.weight >= 0);
export const eventMap = (evs: Ev[]): Map<number, number> => new Map(evs.map((e) => [parseIso(e.iso), e.weight]));
