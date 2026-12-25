/** L2 · 整本头寸的风险阶梯:按标准期限点拆 vega,按即期情景全部重估(纯函数)
 *  不变量:某一点的 vega × 波动率变动 = 只动这一点再全部重估的一阶损益;曲线是平的、周末和事件不加权时各点之和等于总 vega
 *         (加了权重,期限点动 1%,夹在中间的日子 σ 不一定正好动 1%,两者就会有出入);
 *         即期阶梯中间一格损益为零,delta 是损益对即期的导数,gamma 是 delta 的导数。
 */
import { gk } from "./gk";
import type { BookMarket, Position } from "./book";
import { addDays, diffDays, parseIso } from "./dates";
import type { VolCurve, VolNode } from "./volterm";

export interface Line { p: Position; days: number; day: number; sigma: number; n: number; } // day:到期日;n:带方向的外币名义

/** 能估值的头寸:同一货币对、未到期、数字读得懂。没填到期日的跟随全局期限 T */
export function lines(book: Position[], m: BookMarket, today: number, volOf: (p: Position, day: number) => number): Line[] {
  return book.flatMap((p) => {
    const days = p.expiry ? diffDays(today, parseIso(p.expiry)) : m.T * 365, day = addDays(today, Math.round(days)); // 跟随 T 的不是整天:估值照用,和头寸簿一致;查曲线才取整
    if (p.pair !== m.pair || !(days >= 0) || !(p.K > 0) || !Number.isFinite(p.notional)) return [];
    const sigma = day === today ? p.sigma : volOf(p, day); // 周末权重取 0、又在周末到期时 σ 为 0:按折现后的内在价值算,不能漏掉
    return sigma >= 0 ? [{ p, days, day, sigma, n: (p.side === "buy" ? 1 : -1) * p.notional }] : [];
  });
}

export interface Greeks { pv: number; delta: number; gamma: number; vega: number; theta: number; } // 单位同头寸簿:gamma 是即期动 1% 时 delta 的变化,vega 每 1%,theta 每日历日
function sum(ls: Line[], m: BookMarket, S: number): Greeks {
  const out: Greeks = { pv: 0, delta: 0, gamma: 0, vega: 0, theta: 0 };
  for (const { p, days, sigma, n } of ls) {
    const g = gk(p.cp, { S, K: p.K, rd: m.rd, rf: m.rf, sigma, T: days / 365 }), fin = (x: number) => (Number.isFinite(x) ? x : 0); // 到期当天正好在行权价上:尖峰记 0;当天也没有“再过一天”,theta 记 0
    out.pv += n * g.price; out.delta += n * g.deltaSpot; out.gamma += n * fin(g.gamma) * S * 0.01; out.vega += n * g.vegaPct; out.theta += days > 0 ? n * g.thetaDay : 0;
  }
  return out;
}

export interface SpotRow extends Greeks { shock: number; S: number; pnl: number; hedged: number; }
/** 即期阶梯:每一格把整本头寸重估一遍。各笔的 σ 不随即期动(sticky strike)。
 *  hedged:先按现价用即期对冲掉现有 delta、途中不再调整的损益,只剩 gamma 的输赢 */
export function spotLadder(ls: Line[], m: BookMarket, shocks: number[]): SpotRow[] {
  const base = sum(ls, m, m.S);
  return shocks.map((shock) => { const S = m.S * (1 + shock), g = sum(ls, m, S), pnl = g.pv - base.pv; return { shock, S, ...g, pnl, hedged: pnl - base.delta * (S - m.S) }; });
}

export interface PillarRow { label: string; vega: number; weighted: number; n: number; gamma: number; theta: number; }
/** 期限阶梯。vega 按“这一点的 σ 动 1%”拆:两点之间到期的头寸,两边各分一部分。
 *  gamma、theta 和笔数按到期日落在哪一段归类(前一点之后、到这一点为止),最后一点之后另起一行。
 *  weighted:折成 refDays 天的等价 vega,对应“短端波动率动得比长端多”的经验规律。每笔按自己的到期天数乘 √(refDays ÷ 天数),
 *  不用期限点的天数:期限点填得少时,远端头寸会被短端的天数放大几倍 */
export function pillarLadder(ls: Line[], m: BookMarket, today: number, nodes: VolNode[], curve: VolCurve, refDays = 91): PillarRow[] {
  const ns = [...nodes].sort((a, b) => a.day - b.day);
  const rows = [...ns.map((x) => x.label), `${ns[ns.length - 1].label} 以后`].map((label): PillarRow => ({ label, vega: 0, weighted: 0, n: 0, gamma: 0, theta: 0 }));
  for (const l of ls) {
    const g = sum([l], m, m.S), at = ns.findIndex((x) => x.day >= l.day), row = rows[at < 0 ? ns.length : at];
    row.n++; row.gamma += g.gamma; row.theta += g.theta;
    if (l.day > today) curve.sens(l.day).forEach((w, i) => { rows[i].vega += g.vega * w; rows[i].weighted += g.vega * w * Math.sqrt(refDays / l.days); });
  }
  return rows;
}
