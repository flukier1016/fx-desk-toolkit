/** L2 · 客户结构:给定保护价(或障碍),反解让总权利金为零的另一个参数。
 *  buy = 客户将来要买外币(进口商):保护腿是看涨,融资腿是看跌;sell = 要卖外币(出口商):两者互换。
 *  各腿波动率从微笑取;敲出远期的两条障碍腿按 vanna-volga 做微笑修正,没给 vv 时只用 ATM 波动率。
 */
import { fwd, gkPrice, type CP } from "./gk";
import { knockOut } from "./barrier";
import { noTouch } from "./digital";
import type { VannaVolga } from "./vannavolga";

export type StructId = "range" | "participating" | "seagull" | "ko-forward";
export type Dir = "buy" | "sell";
export interface StructMkt { S: number; rd: number; rf: number; T: number; sigma: number; vol: (K: number) => number; vv?: VannaVolga; }
export interface StructLeg { cp: CP; K: number; qty: number; sigma: number; price: number; B?: number; } // 微笑修正过的障碍腿没有单一的 σ,记 NaN
export interface Structure {
  F: number; legs: StructLeg[]; net: number;
  solved: number;                 // 反解出来的那个数:融资腿行权价、参与率或敲出远期的执行价
  rate: (sT: number) => number;   // 到期即期为 sT 时客户的实际汇率(敲出远期指未敲出)
  flat?: number;                  // 敲出远期:只用 ATM 波动率时的执行价
  capped?: boolean;               // 敲出远期:微笑修正越过了无套利边界,不可靠
}
export type StructError = "input" | "side" | "order" | "none";
export const STRUCT_ERRORS: Record<StructError, string> = {
  input: "行权价和障碍要为正数",
  side: "保护价要放在比远期差的一侧:买外币不低于远期,卖外币不高于远期",
  order: "第二个价位要在保护价的更外侧;敲出障碍要在现价的不利一侧",
  none: "这组参数没有零成本解",
};

const root = (f: (x: number) => number, lo: number, hi: number): number => {
  const up = f(hi) > 0;
  for (let i = 0; i < 200; i++) { const m = 0.5 * (lo + hi); if (m === lo || m === hi) break; if (f(m) > 0 === up) hi = m; else lo = m; }
  return 0.5 * (lo + hi);
};

/** K:保护价(敲出远期不用);K2:海鸥的封顶价,或敲出障碍 */
export function buildStructure(id: StructId, dir: Dir, m: StructMkt, K: number, K2 = NaN): Structure | StructError {
  const F = fwd(m.S, m.rd, m.rf, m.T), s = dir === "buy" ? 1 : -1, prot: CP = dir === "buy" ? "call" : "put", fin: CP = dir === "buy" ? "put" : "call";
  const px = (cp: CP, k: number) => gkPrice(cp, { S: m.S, K: k, rd: m.rd, rf: m.rf, sigma: m.vol(k), T: m.T });
  const leg = (cp: CP, k: number, qty: number): StructLeg => ({ cp, K: k, qty, sigma: m.vol(k), price: px(cp, k) });
  const done = (legs: StructLeg[], solved: number): Structure => ({
    F, legs, solved, net: legs.reduce((a, l) => a + l.qty * l.price, 0),
    rate: (x) => x - s * legs.reduce((a, l) => a + l.qty * Math.max(l.cp === "call" ? x - l.K : l.K - x, 0), 0),
  });
  if (![F, m.sigma, m.T].every((x) => x > 0)) return "input";

  if (id === "ko-forward") {
    if (!(K2 > 0)) return "input";
    if (s * (K2 - m.S) <= 0) return "order";
    // 看涨 − 看跌 = S_T·1(没碰到) − K·1(没碰到),零成本执行价就是两个不触碰价格之比
    const ud = dir === "buy" ? "up" : "down", { vv } = m;
    const alive = noTouch(m.S, K2, m.rd, m.rf, m.sigma, m.T);
    if (!(alive > 1e-8)) return "none"; // 几乎必然敲出:两个价格都只剩舍入误差,比值没有意义
    const flat = noTouch(m.S, K2, m.rd, m.rf, m.sigma, m.T, "for") / alive;
    const a = vv?.noTouch(K2, "for"), c = vv?.noTouch(K2);
    const legsAt = (k: number) => ([[prot, 1], [fin, -1]] as const).map(([cp, qty]) => {
      const x = vv?.barrier(cp, ud, "out", { K: k, B: K2 });
      return { cp, K: k, qty, sigma: x ? NaN : m.sigma, price: x ? x.price : knockOut(cp, ud, { S: m.S, K: k, B: K2, rd: m.rd, rf: m.rf, sigma: m.sigma, T: m.T }), B: K2, capped: x?.capped };
    });
    const net = (k: number) => legsAt(k).reduce((sum, l) => sum + l.qty * l.price, 0);
    // 微笑修正把某个价格夹在边界上时,那个比值不再让两条腿正好抵消,从它出发用割线法找净权利金为零的地方
    let k = a && c ? a.price / c.price : flat, n1 = net(k);
    if (Math.abs(n1) > 1e-12 * m.S) {
      let x0 = k * 1.001, n0 = net(x0);
      for (let i = 0; i < 30 && Math.abs(n1) > 1e-13 * m.S && n1 !== n0; i++) {
        [x0, n0, k] = [k, n1, k - (n1 * (k - x0)) / (n1 - n0)];
        n1 = net(k);
      }
    }
    if (!(k > 0 && k < Infinity && Math.abs(n1) < 1e-9 * m.S)) return "none";
    const legs = legsAt(k);
    return { ...done(legs.map(({ capped: _, ...l }) => l), k), flat, capped: Boolean(a?.capped || c?.capped || legs.some((l) => l.capped)) };
  }

  if (!(K > 0)) return "input";
  if (id === "seagull") {
    if (!(K2 > 0)) return "input";
    if (s * (K2 - K) <= 0) return "order";
  } else if (s * (K - F) < -1e-9 * F) return "side";

  if (id === "participating") {
    const cost = px(prot, K), credit = px(fin, K);
    if (!(credit > 0) || cost > credit * (1 + 1e-12)) return "none";
    return done([leg(prot, K, 1), leg(fin, K, -Math.min(1, cost / credit))], 1 - Math.min(1, cost / credit));
  }
  const need = px(prot, K) - (id === "seagull" ? px(prot, K2) : 0); // 要靠卖出融资腿收回的权利金
  const f = (k: number) => px(fin, k) - need, far = dir === "buy" ? K / 20 : K * 20;
  if (!(need > 0) || f(far) > 0 || f(K) < -1e-12 * F) return "none";
  const kf = f(K) <= 0 ? K : root(f, Math.min(far, K), Math.max(far, K));
  return done([leg(prot, K, 1), ...(id === "seagull" ? [leg(prot, K2, -1)] : []), leg(fin, kf, -1)], kf);
}
