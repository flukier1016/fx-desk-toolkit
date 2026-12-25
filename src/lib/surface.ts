/** L2 · 把 ATM/RR/BF 报价变成一条可按行权价取值的微笑:锚点行权价 + SABR 参数。
 *  微笑页、组合策略、客户结构都从这里取,同一组报价只对应一条微笑。 */
import { fwd, type DeltaConv } from "./gk";
import { calibrateSabr, sabrVol, type SabrParams } from "./sabr";
import { smileStrikes, type SmileStrikeRow } from "./smile";
import { defaultDelta, pairConv, type AtmConv } from "./conventions";

export interface SmileInputs {
  S: number; rd: number; rf: number; T: number; sigma: number;
  rr25: number; bf25: number; rr10?: number; bf10?: number;
}
export interface SmileModel {
  F: number; rows: SmileStrikeRow[]; sabr: SabrParams; rmse: number;
  exact: boolean; // false:报价超出 SABR 能表达的形状,曲线只是最小二乘近似
  vol: (K: number) => number;
}

/** 输入不全或某个锚点行权价不存在时返回 null */
export function buildSmile(m: SmileInputs, conv: DeltaConv, wings = false, atm: AtmConv = "dns"): SmileModel | null {
  const base = [m.S, m.rd, m.rf, m.T, m.sigma, m.rr25, m.bf25];
  if (!base.every(Number.isFinite) || m.S <= 0 || m.T <= 0 || m.sigma <= 0) return null;
  const with10 = wings && Number.isFinite(m.rr10) && Number.isFinite(m.bf10);
  const rows = smileStrikes(
    { atm: m.sigma, rr25: m.rr25, bf25: m.bf25, ...(with10 ? { rr10: m.rr10, bf10: m.bf10 } : {}) }, m.S, m.rd, m.rf, m.T, conv, atm,
  );
  const at = (label: string) => rows.find((r) => r.label === label)!;
  const p = at("25ΔP"), a = at("ATM"), c = at("25ΔC"), F = fwd(m.S, m.rd, m.rf, m.T);
  if (![p, a, c].every((r) => r.sigma > 0 && Number.isFinite(r.strike)) || !(p.strike < a.strike && a.strike < c.strike)) return null;
  const { params, rmse, exact } = calibrateSabr({
    F, T: m.T, Katm: a.strike, sigAtm: a.sigma, Kp: p.strike, sigP: p.sigma, Kc: c.strike, sigC: c.sigma,
  });
  return { F, rows, sabr: params, rmse, exact, vol: (K) => sabrVol(F, K, m.T, params) };
}

/** 按货币对和期限的默认约定建微笑,页面之间共用时走这里 */
export function pairSmile(pair: string, m: SmileInputs, wings = false): SmileModel | null {
  const c = pairConv(pair);
  return buildSmile(m, defaultDelta(c, m.T), wings, c.atm);
}
