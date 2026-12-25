/** 引擎自检器 —— 把不变量测试搬进浏览器实时跑(与 vitest 同源的核心恒等式)
 *  方法论:每个模型必须带"恒等式/极限/往返"三类不变量;自检面板一键全绿才可信。
 */
import { Phi, PhiInv } from "./norm";
import { gk, gkPrice, strikeFromDelta, atmStrike, vanna, impliedVol, fwd, type GKInputs } from "./gk";
import { smileNodes } from "./smile";
import { barrierPrice, knockIn, knockOut } from "./barrier";
import { cashDigital, doubleNoTouch, oneTouch, noTouch, smileDigital } from "./digital";
import { forwardRate, impliedRd } from "./cip";
import { priceStrategy } from "./strategy";
import { sabrVol, calibrateSabr } from "./sabr";
import { optionDates, pairCal, spotDate } from "./calendar";
import { addDays, diffDays, parseIso } from "./dates";
import { buildVolCurve } from "./volterm";
import { buildStructure } from "./structures";
import { crossRate } from "./cross";
import { ndfFair, ndfYield } from "./ndf";
import { vannaVolga } from "./vannavolga";

export interface CheckResult { name: string; pass: boolean; detail: string; }

const ok = (name: string, err: number, tol: number): CheckResult => ({
  name, pass: Math.abs(err) < tol, detail: `|误差| ${Math.abs(err).toExponential(2)} < ${tol}`,
});

export function runSelfTests(): CheckResult[] {
  const out: CheckResult[] = [];
  const b: GKInputs = { S: 7.2, K: 7.25, rd: 0.019, rf: 0.043, sigma: 0.055, T: 0.25 };

  // 1. 正态往返
  out.push(ok("Φ⁻¹∘Φ 往返(x=1.234)", PhiInv(Phi(1.234)) - 1.234, 1e-8));
  // 2. BS 经典基准
  out.push(ok("BS 基准 C(100,100,5%,20%,1y)=10.4506", gkPrice("call", { S: 100, K: 100, rd: 0.05, rf: 0, sigma: 0.2, T: 1 }) - 10.450583572185565, 1e-9));
  // 3. put-call parity
  out.push(ok("Put–Call Parity", gkPrice("call", b) - gkPrice("put", b) - (b.S * Math.exp(-b.rf * b.T) - b.K * Math.exp(-b.rd * b.T)), 1e-12));
  // 4. PA delta 恒等式
  { const r = gk("call", b); out.push(ok("PA delta ≡ Δspot − V/S", r.deltaPA - (r.deltaSpot - r.price / b.S), 1e-12)); }
  // 5. delta→K→delta 往返
  { const K = strikeFromDelta("call", 0.25, b.S, b.rd, b.rf, b.sigma, b.T, "spot");
    out.push(ok("25Δ→K→Δ 往返", Math.abs(gk("call", { ...b, K }).deltaSpot) - 0.25, 1e-8)); }
  // 6. DNS 跨式零 delta
  { const K = atmStrike("dns", b.S, b.rd, b.rf, b.sigma, b.T);
    out.push(ok("DNS 跨式 Δ 之和=0", gk("call", { ...b, K }).deltaSpot + gk("put", { ...b, K }).deltaSpot, 1e-12)); }
  // 7. smile 重建恒等式
  { const n = smileNodes({ atm: 0.055, rr25: 0.008, bf25: 0.003 });
    const c = n.find(x => x.label === "25ΔC")!.sigma, p = n.find(x => x.label === "25ΔP")!.sigma;
    out.push(ok("σ25c−σ25p=RR", c - p - 0.008, 1e-14)); }
  // 8. 障碍 in–out 平价
  { const c = { S: 7.2, K: 7.25, B: 7.0, rd: 0.019, rf: 0.043, sigma: 0.055, T: 0.25 };
    out.push(ok("KI+KO=香草", knockIn("call", "down", c) + knockOut("call", "down", c) - gkPrice("call", c), 1e-9)); }
  // 9. 数字对称: cashCall+cashPut = df
  out.push(ok("数字 C+P = e^{-rd T}", cashDigital("call", b) + cashDigital("put", b) - Math.exp(-b.rd * b.T), 1e-12));
  // 10. 触碰互补: OT+NT = df
  out.push(ok("OT+NT = e^{-rd T}", oneTouch(7.2, 7.0, b.rd, b.rf, b.sigma, b.T) + noTouch(7.2, 7.0, b.rd, b.rf, b.sigma, b.T) - Math.exp(-b.rd * b.T), 1e-12));
  // 11. CIP 反解往返
  { const F = forwardRate(7.2, 0.019, 0.043, 0.5, "simple");
    out.push(ok("CIP: F 反推 rd 往返", impliedRd(7.2, F, 0.043, 0.5, "simple") - 0.019, 1e-12)); }
  // 12. 策略可加性: straddle = call + put
  { const legs = [
      { cp: "call" as const, K: 7.25, qty: 1, sigma: 0.055 },
      { cp: "put" as const, K: 7.25, qty: 1, sigma: 0.055 },
    ];
    const s = priceStrategy(legs, { S: 7.2, rd: 0.019, rf: 0.043, T: 0.25 });
    out.push(ok("策略=Σ腿(跨式)", s.price - (gkPrice("call", b) + gkPrice("put", b)), 1e-12)); }
  // 13. vanna 有限差分对拍
  { const h = 1e-5;
    const up = gk("call", { ...b, sigma: b.sigma + h }).deltaSpot;
    const dn = gk("call", { ...b, sigma: b.sigma - h }).deltaSpot;
    out.push(ok("vanna ≡ ∂Δ/∂σ(对拍)", vanna(b) - (up - dn) / (2 * h), 1e-4)); }
  // 14. 隐含波动率价格往返
  { const price = gkPrice("call", b);
    const iv = impliedVol("call", price, b.S, b.K, b.rd, b.rf, b.T);
    out.push(ok("隐含σ 价格往返", gkPrice("call", { ...b, sigma: iv }) - price, 1e-10)); }
  // 15. SABR 三点校准锚点复现
  { const atm = 0.055, rr = 0.008, bf = 0.003;
    const sigC = atm + bf + rr / 2, sigP = atm + bf - rr / 2;
    const F = fwd(b.S, b.rd, b.rf, b.T);
    const Katm = atmStrike("dns", b.S, b.rd, b.rf, atm, b.T);
    const Kc = strikeFromDelta("call", 0.25, b.S, b.rd, b.rf, sigC, b.T, "spot");
    const Kp = strikeFromDelta("put", 0.25, b.S, b.rd, b.rf, sigP, b.T, "spot");
    const { params } = calibrateSabr({ F, T: b.T, Katm, sigAtm: atm, Kp, sigP, Kc, sigC });
    out.push(ok("SABR 校准复现 25ΔC 锚点", sabrVol(F, Kc, b.T, params) - sigC, 1e-9)); }

  // 16 到 19:公开文献的印刷值(出处见 published.fixture.json)
  out.push(ok("Haug 1998 敲出看涨,返还金 3 = 9.0246", barrierPrice("call", "down", "out", { S: 100, K: 90, B: 95, rebate: 3, rd: 0.08, rf: 0.04, sigma: 0.25, T: 0.5 }) - 9.0246, 1e-4));
  out.push(ok("Broadie–Glasserman–Kou 1997 离散障碍 = 6.322", barrierPrice("call", "down", "out", { S: 100, K: 100, B: 85, rd: 0.1, rf: 0, sigma: 0.3, T: 0.2 }, 50) - 6.322, 5.1e-4));
  out.push(ok("Haug 2007 双边不触碰 = 0.98716", doubleNoTouch(100, 80, 120, 0.05, 0.02, 0.1, 0.25) - 0.98716, 1e-5));
  { const m = { S: 1.3088, rd: 0.003525, rf: 0.020113, sigma: 0.22359, T: 31 / 365 }, K = (cp: "call" | "put") => strikeFromDelta(cp, 0.25, m.S, m.rd, m.rf, m.sigma, m.T, "spot");
    out.push(ok("Reiswich–Wystup 2010 市场宽跨 = 0.0254782", gkPrice("call", { ...m, K: K("call") }) + gkPrice("put", { ...m, K: K("put") }) - 0.0254782, 1e-7)); }
  // 20 到 24:日历、期限结构、客户结构、交叉盘、NDF
  { const cal = pairCal("EUR", "USD"), t = parseIso("2026-12-24"), o = optionDates(t, { label: "1M", n: 1, unit: "M" }, cal);
    out.push(ok("起息日:EURUSD 12-24 成交,12-29 交割;期权到期日的即期就是交割日", diffDays(parseIso("2026-12-29"), spotDate(t, cal)) + diffDays(o.delivery, spotDate(o.expiry, cal)), 0.5)); }
  { const t = parseIso("2026-12-25"), c = buildVolCurve(t, [{ label: "1M", day: addDays(t, 31), vol: 0.05 }, { label: "3M", day: addDays(t, 91), vol: 0.06 }], 0.3)!, x = addDays(t, 40), y = addDays(t, 80);
    out.push(ok("期限结构:总方差可加", c.variance(x) + (c.fwdVol(x, y) ** 2 * 40) / 365 - c.variance(y), 1e-14)); }
  { const r = buildStructure("range", "buy", { ...b, vol: (K) => 0.055 + 0.1 * Math.log(K / 7.2) }, 7.25);
    out.push(ok("区间远期:反解后净权利金为零", typeof r === "string" ? NaN : r.net, 1e-10)); }
  { const e = { base: "EUR", quote: "USD", bid: 1.08, ask: 1.0802 }, c = { base: "USD", quote: "CNH", bid: 7.21, ask: 7.2105 };
    out.push(ok("交叉盘:倒过来报,买卖价互为倒数", crossRate(e, c, "EUR", "CNH")!.bid * crossRate(c, e, "CNH", "EUR")!.ask - 1, 1e-14)); }
  out.push(ok("NDF:公允价 ⇄ 隐含收益率往返", ndfYield(7.2, ndfFair(7.2, 0.019, 0.043, 91, "ACT/365"), 0.043, 91, "ACT/365") - 0.019, 1e-13));
  // 25、26:微笑修正
  { const m = { S: 1.30265, rd: 0.0039788, rf: 0.0009418, sigma: 0.09525, T: 2 }, [vP, vC] = [0.10891, 0.09197], K = (cp: "call" | "put", v: number) => strikeFromDelta(cp, 0.25, m.S, m.rd, m.rf, v, m.T, "forward");
    const rows = [{ label: "25ΔP", strike: K("put", vP), sigma: vP }, { label: "ATM", strike: atmStrike("dns", m.S, m.rd, m.rf, m.sigma, m.T), sigma: m.sigma }, { label: "25ΔC", strike: K("call", vC), sigma: vC }];
    out.push(ok("QuantLib 障碍的 vanna-volga 修正价 = 0.253767", vannaVolga({ ...m, smile: { rows, vol: () => 0.09261 } }).barrier("put", "up", "out", { K: 1.56345, B: 1.6 }).price - 0.253767, 1e-5)); }
  { const vol = (K: number) => 0.055 + 0.1 * Math.log(K / 7.2), h = 1e-4, at = (K: number) => gkPrice("call", { ...b, K, sigma: vol(K) });
    out.push(ok("微笑上的数字 = 无限窄的看涨价差", smileDigital("call", b, vol) - (at(b.K - h) - at(b.K + h)) / (2 * h), 1e-6)); }
  return out;
}
