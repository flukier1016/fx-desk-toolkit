/** ATM 期限结构的存档与取数:期限结构页读写,风险阶梯页只读 */
import { FWD_TENORS, optionDates, type PairCal } from "../lib/calendar";
import { addDays, isWeekend, parseIso } from "../lib/dates";
import { buildVolCurve, type VolNode } from "../lib/volterm";
import { isRecord, load, num } from "./store";

/** 报价的标准期限 */
export const TEN = FWD_TENORS.filter((t) => ["1W", "2W", "1M", "2M", "3M", "6M", "9M", "1Y"].includes(t.label));
/** 没填报价时的示例形状:各期限 σ 的相对高低 */
const SHAPE: Record<string, number> = { "1W": 0.9, "2W": 0.93, "1M": 0.96, "2M": 0.98, "3M": 1, "6M": 1.04, "9M": 1.06, "1Y": 1.08 };
export interface Ev { iso: string; weight: number }
export interface Saved { vols: Record<string, Record<string, number>>; weekend: number; events: Ev[] }
export const KEY = "fx-volterm-v1";
const parse = (r: unknown): Saved | null => !isRecord(r) ? null : {
  vols: isRecord(r.vols) ? Object.fromEntries(Object.entries(r.vols).flatMap(([p, v]) => (isRecord(v) ? [[p, Object.fromEntries(Object.entries(v).filter(([, x]) => num(x) !== null)) as Record<string, number>]] : []))) : {},
  weekend: num(r.weekend) ?? 0.3,
  events: Array.isArray(r.events) ? r.events.flatMap((e) => (isRecord(e) && typeof e.iso === "string" ? [{ iso: e.iso, weight: num(e.weight) ?? NaN }] : [])).slice(0, 6) : [],
};
export const loadVolTerm = (): Saved => load(KEY, parse, { vols: {}, weekend: 0.3, events: [] });
export const workday = (d: number): number => { while (isWeekend(d)) d = addDays(d, 1); return d; };
export const validEvents = (st: Saved): Ev[] => st.events.filter((e) => Number.isFinite(parseIso(e.iso)) && e.weight >= 0);
export const eventMap = (evs: Ev[]): Map<number, number> => new Map(evs.map((e) => [parseIso(e.iso), e.weight]));
/** 这个货币对填过至少一个能用的报价 */
export const quoted = (st: Saved, pair: string): boolean => TEN.some((t) => st.vols[pair]?.[t.label] > 0);
/** 期限点。填过报价就只用填过的那几个,中间靠插值。一个都没填时:期限结构页用示例形状,并让它在期限 T 处正好等于顶部的 σ
 *  (所以把曲线上某一点写回顶部之后,曲线不变);给头寸估值不能用编出来的形状,flat 让各点都取顶部的 σ。
 *  节假日前后两个期限会同一天到期,只留前一个 */
export function pillars(st: Saved, m: { pair: string; sigma: number; T: number }, asof: number, cal: PairCal, flat = false): VolNode[] {
  if (!Number.isFinite(asof) || isWeekend(asof)) return [];
  const all = TEN.map((t): VolNode => ({ label: t.label, day: optionDates(asof, t, cal).expiry, vol: (st.vols[m.pair]?.[t.label] ?? NaN) / 100 }));
  const distinct = (ns: VolNode[]) => ns.filter((n, i) => ns.findIndex((x) => x.day === n.day) === i);
  const own = distinct(all.filter((n) => n.vol > 0));
  if (own.length) return own;
  if (flat) return distinct(all.map((n) => ({ ...n, vol: m.sigma })));
  const shape = distinct(all.map((n) => ({ ...n, vol: SHAPE[n.label] }))), curve = buildVolCurve(asof, shape, st.weekend, eventMap(validEvents(st)));
  const k = m.sigma / (curve && m.T > 0 ? curve.vol(addDays(asof, Math.max(1, Math.round(m.T * 365)))) : 1);
  return shape.map((n) => ({ ...n, vol: n.vol * k }));
}
