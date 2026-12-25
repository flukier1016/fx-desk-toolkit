/** L2 · 波动率期限结构:在总方差上插值(两个节点之间远期方差率不变),可给周末和事件日不同的权重。
 *  直接在波动率上线性插值会造出不存在的远期波动率,节点附近尤其明显。
 */
import { addDays, diffDays, isWeekend } from "./dates";

export interface VolNode { label: string; day: number; vol: number; } // day = 到期日
export interface VolCurve {
  /** 从今天到该日的总方差 */
  variance: (day: number) => number;
  vol: (day: number) => number;
  /** 两个日期之间的远期波动率;总方差下降(日历套利)时为 NaN */
  fwdVol: (from: number, to: number) => number;
  /** 总方差比前一个节点还低的节点 */
  broken: VolNode[];
}

/** weight(day):该日承担的方差权重,普通日 1,周末常取 0 到 0.5,央行议息或非农日可取 2 以上 */
export function buildVolCurve(today: number, nodes: VolNode[], weekend = 1, events: ReadonlyMap<number, number> = new Map()): VolCurve | null {
  const ns = [...nodes].sort((a, b) => a.day - b.day);
  if (!Number.isFinite(today) || ns.length === 0 || weekend < 0 || [...events.values()].some((w) => !(w >= 0))) return null;
  if (ns.some((n, i) => !(n.vol > 0) || !Number.isFinite(n.day) || n.day <= (i ? ns[i - 1].day : today))) return null;

  const weight = (day: number) => events.get(day) ?? (isWeekend(day) ? weekend : 1);
  const span = (from: number, to: number) => { let s = 0; for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) s += weight(d); return s; };
  const pts = [{ day: today, W: 0 }, ...ns.map((n) => ({ day: n.day, W: (n.vol * n.vol * diffDays(today, n.day)) / 365 }))];

  const variance = (day: number): number => {
    if (!(day > today)) return 0;
    let i = pts.findIndex((p) => p.day >= day);
    if (i < 0) i = pts.length - 1; // 最后一个节点之后:沿用最后一段的方差率
    const lo = pts[i - 1], hi = pts[i], whole = span(lo.day, hi.day);
    // 整段权重为 0(如只隔一个周末而周末权重取 0)时退回按日历日分摊
    const share = whole > 0 ? span(lo.day, day) / whole : diffDays(lo.day, day) / diffDays(lo.day, hi.day);
    return lo.W + (hi.W - lo.W) * share;
  };
  return {
    variance,
    vol: (day) => Math.sqrt((variance(day) * 365) / diffDays(today, day)),
    fwdVol: (from, to) => (to > from ? Math.sqrt(((variance(to) - variance(from)) * 365) / diffDays(from, to)) : NaN),
    broken: ns.filter((_, i) => pts[i + 1].W < pts[i].W),
  };
}
