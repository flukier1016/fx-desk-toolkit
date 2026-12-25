/** L2 · 把 ATM/RR/BF 报价变成一条可按行权价取值的微笑:锚点行权价 + SABR 参数。
 *  微笑页、组合策略、客户结构都从这里取,同一组报价只对应一条微笑。 */
import { fwd, gk, gkPrice, strikeFromDelta, type CP, type DeltaConv, type GKInputs } from "./gk";
import { calibrateSabr, sabrVol, type SabrParams } from "./sabr";
import { smileStrikes, type SmileStrikeRow } from "./smile";
import { defaultDelta, pairConv, type AtmConv, type BfConv } from "./conventions";

export interface SmileInputs {
  S: number; rd: number; rf: number; T: number; sigma: number;
  rr25: number; bf25: number; rr10?: number; bf10?: number;
}
export interface SmileModel {
  F: number; rows: SmileStrikeRow[]; sabr: SabrParams; rmse: number;
  exact: boolean; // false:报价超出 SABR 能表达的形状,曲线只是最小二乘近似
  bf25: number;   // 微笑口径的 BF:两翼 σ 的均值减 ATM
  vol: (K: number) => number;
}

type Marks = { m: SmileInputs; conv: DeltaConv; atm: AtmConv; wings: boolean };
/** bf25 已是微笑口径(两翼均值减 ATM)时,直接按三个锚点校准 */
function calibrate({ m, conv, atm, wings }: Marks, bf25: number): SmileModel | null {
  const rows = smileStrikes(
    { atm: m.sigma, rr25: m.rr25, bf25, ...(wings ? { rr10: m.rr10, bf10: m.bf10 } : {}) }, m.S, m.rd, m.rf, m.T, conv, atm,
  );
  const at = (label: string) => rows.find((r) => r.label === label)!;
  const p = at("25ΔP"), a = at("ATM"), c = at("25ΔC"), F = fwd(m.S, m.rd, m.rf, m.T);
  if (![p, a, c].every((r) => r.sigma > 0 && Number.isFinite(r.strike)) || !(p.strike < a.strike && a.strike < c.strike)) return null;
  const { params, rmse, exact } = calibrateSabr({
    F, T: m.T, Katm: a.strike, sigAtm: a.sigma, Kp: p.strike, sigP: p.sigma, Kc: c.strike, sigC: c.sigma,
  });
  return { F, rows, sabr: params, rmse, exact, bf25, vol: (K) => sabrVol(F, K, m.T, params) };
}

/** 市场宽跨 → 微笑口径的 BF。离岸报的 BF 对应一笔宽跨:两条腿同用 σ = ATM + BF 定价,25Δ 行权价也按这个 σ 反解。
 *  微笑给这同样两个行权价定价,总价要与它相等;满足这一点的“两翼均值减 ATM”才能拿去算两翼的 σ。
 *  RR 接近零时两者几乎相同,RR 大时差得多(Reiswich–Wystup 2010 的 USDJPY:报价 0.184%,微笑上是 0.419%) */
function fromMarketStrangle(k: Marks): SmileModel | null {
  const { S, rd, rf, T, sigma, bf25 } = k.m, ms = sigma + bf25;
  if (!(ms > 0)) return null;
  const at = (cp: CP, v: number): GKInputs => ({ S, rd, rf, T, sigma: v, K: strikeFromDelta(cp, 0.25, S, rd, rf, ms, T, k.conv) });
  const c = at("call", ms), p = at("put", ms);
  const target = gkPrice("call", c) + gkPrice("put", p), slope = gk("call", c).vega + gk("put", p).vega;
  let x = bf25, fx = NaN, x0 = NaN, f0 = NaN, best: SmileModel | null = null;
  for (let i = 0; i < 25; i++) {
    const model = calibrate(k, x);
    if (!model) return best && { ...best, exact: false };
    fx = gkPrice("call", { ...c, sigma: model.vol(c.K) }) + gkPrice("put", { ...p, sigma: model.vol(p.K) }) - target;
    best = model;
    if (Math.abs(fx) < 1e-11 * S) return model;
    const step = Number.isFinite(f0) && fx !== f0 ? (fx * (x - x0)) / (fx - f0) : fx / slope; // 第一步用 vega 当斜率,之后割线
    [x0, f0, x] = [x, fx, x - Math.max(-0.02, Math.min(0.02, step))];
  }
  return best && { ...best, exact: false };
}

/** 输入不全或某个锚点行权价不存在时返回 null。10Δ 的 BF 一律按微笑口径(它不参与校准,只用来对照外推) */
export function buildSmile(m: SmileInputs, conv: DeltaConv, wings = false, atm: AtmConv = "dns", bf: BfConv = "smile"): SmileModel | null {
  const base = [m.S, m.rd, m.rf, m.T, m.sigma, m.rr25, m.bf25];
  if (!base.every(Number.isFinite) || m.S <= 0 || m.T <= 0 || m.sigma <= 0) return null;
  const k: Marks = { m, conv, atm, wings: wings && Number.isFinite(m.rr10) && Number.isFinite(m.bf10) };
  return bf === "market" ? fromMarketStrangle(k) : calibrate(k, m.bf25);
}

/** 按货币对和期限的默认约定建微笑,页面之间共用时走这里 */
export function pairSmile(pair: string, m: SmileInputs, wings = false): SmileModel | null {
  const c = pairConv(pair);
  return buildSmile(m, defaultDelta(c, m.T), wings, c.atm, c.bf);
}
