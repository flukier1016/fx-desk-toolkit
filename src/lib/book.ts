/** L2 · 头寸簿:每笔按自己的货币对和到期日估值,再按到期分桶(纯函数)
 *  只给当前货币对估值:手上只有这一对的行情,拿它去算别的货币对得到的是错数,不如不算。
 *  不变量: 各桶之和 = 合计; 买一笔卖一笔同样的合约,合计为 0。
 */
import { PAIRS } from "./conventions";
import { gk, vanna, type CP } from "./gk";
import { diffDays, parseIso } from "./dates";

export interface Position {
  id: string;
  ts: number;        // 录入时间戳
  pair: string;
  side: "buy" | "sell";
  cp: CP;
  K: number;
  sigma: number;     // 成交波动率(小数)
  notional: number;  // 外币名义
  expiry?: string;   // 到期日 YYYY-MM-DD;没填就跟随全局期限 T,填了但读不懂则不估值
  note: string;
}

/** 旧版头寸没记货币对:行权价离当前即期不远就归当前货币对,否则归初值最接近的那一对 */
export function guessPair(K: number, mkt: { pair: string; S: number }): string {
  const far = (S: number) => Math.abs(Math.log(K / S));
  if (far(mkt.S) < 0.3) return mkt.pair;
  return PAIRS.filter((p) => p.symbol !== "CUSTOM").reduce((a, b) => (far(b.init.S) < far(a.init.S) ? b : a)).symbol;
}

export function parseBook(raw: unknown, mkt: { pair: string; S: number }, now: number): Position[] {
  if (!Array.isArray(raw)) return [];
  const pos = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;
  return raw.flatMap((p: Record<string, unknown> | null) => {
    if (!p || typeof p !== "object" || typeof p.id !== "string") return [];
    if ((p.side !== "buy" && p.side !== "sell") || (p.cp !== "call" && p.cp !== "put")) return [];
    if (!pos(p.K) || !pos(p.sigma) || !pos(p.notional)) return [];
    return [{
      id: p.id, side: p.side, cp: p.cp, K: p.K, sigma: p.sigma, notional: p.notional,
      ts: typeof p.ts === "number" ? p.ts : now,
      pair: typeof p.pair === "string" && p.pair ? p.pair : guessPair(p.K, mkt), // 写了但本工具没收录的(如 USDCHF)原样留着,不改名
      expiry: typeof p.expiry === "string" && p.expiry ? (Number.isFinite(parseIso(p.expiry.slice(0, 10))) ? p.expiry.slice(0, 10) : p.expiry) : undefined,
      note: typeof p.note === "string" ? p.note : "",
    }];
  });
}

export interface Risk {
  pv: number;     // 现值(本币)
  delta: number;  // 即期 delta × 名义(外币)
  gamma: number;  // 即期动 1% 时 delta 的变化(外币)
  vega: number;   // 每 1% 波动率(本币)
  theta: number;  // 每日历日(本币)
  vanna: number;  // 波动率动 1% 时 delta 的变化(外币)
}
export const ZERO: Risk = { pv: 0, delta: 0, gamma: 0, vega: 0, theta: 0, vanna: 0 };
const KEYS = Object.keys(ZERO) as (keyof Risk)[];
export const addRisk = (a: Risk, b: Risk): Risk => Object.fromEntries(KEYS.map((k) => [k, a[k] + b[k]])) as unknown as Risk;

export type Status = "live" | "expired" | "other-pair" | "bad";
export interface Valued { p: Position; status: Status; days: number; risk: Risk | null }

export interface BookMarket { pair: string; S: number; rd: number; rf: number; sigma: number; T: number }

/** vol = "trade" 用每笔的成交波动率;"market" 全部换成当前 ATM */
export function valueBook(book: Position[], m: BookMarket, today: number, vol: "trade" | "market" = "trade"): Valued[] {
  return book.map((p): Valued => {
    const days = p.expiry ? diffDays(today, parseIso(p.expiry)) : m.T * 365;
    if (p.pair !== m.pair) return { p, status: "other-pair", days, risk: null };
    if (days < 0) return { p, status: "expired", days, risk: null };
    const inp = { S: m.S, K: p.K, rd: m.rd, rf: m.rf, sigma: vol === "trade" ? p.sigma : m.sigma, T: days / 365 };
    const g = gk(p.cp, inp), n = (p.side === "buy" ? 1 : -1) * p.notional;
    const spike = (x: number) => (days === 0 && !Number.isFinite(x) ? 0 : x); // 到期当天 S 恰等于 K:gamma 是尖峰,记 0,不让整笔掉出合计
    const risk: Risk = {
      pv: n * g.price, delta: n * g.deltaSpot, gamma: n * spike(g.gamma) * m.S * 0.01,
      vega: n * g.vegaPct, theta: days > 0 ? n * g.thetaDay : 0, vanna: days > 0 ? n * vanna(inp) * 0.01 : 0, // 到期当天没有“再过一天”
    };
    return KEYS.every((k) => Number.isFinite(risk[k])) ? { p, status: "live", days, risk } : { p, status: "bad", days, risk: null };
  });
}

export const totalRisk = (rows: Valued[]): Risk => rows.reduce((a, r) => (r.risk ? addRisk(a, r.risk) : a), ZERO);

/** 到期分桶的上界(天):留出周末和假日顺延的余量。人民币国庆前成交的 1M 有 41 天、3M 有 102 天,1Y 最长 376 天,都要落在自己那一桶。
 *  只有春节、国庆前成交的人民币 1W(14 到 16 天)会归进 1M:那几天它和 2W 同一天到期,按天数分不开 */
export const BUCKETS: { label: string; max: number }[] = [
  { label: "1W 以内", max: 12 }, { label: "1M", max: 45 }, { label: "3M", max: 105 },
  { label: "6M", max: 195 }, { label: "1Y", max: 380 }, { label: "1Y 以上", max: Infinity },
];
export function bucketRisk(rows: Valued[]): { label: string; n: number; risk: Risk }[] {
  return BUCKETS.map(({ label, max }, i) => {
    const min = i ? BUCKETS[i - 1].max : -Infinity;
    const own = rows.filter((r) => r.risk && r.days > min && r.days <= max);
    return { label, n: own.length, risk: totalRisk(own) };
  });
}
