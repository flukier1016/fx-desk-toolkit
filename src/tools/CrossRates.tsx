/** 交叉汇率:两组对美元的双边价合成第三组,和直接报价比较找三角套利;三个波动率之间的相关性 */
import { useEffect, useState } from "react";
import { crossFormula, crossRate, crossSigns, crossVol, impliedCorr, triangular, type TwoWay } from "../lib/cross";
import { fmt, fmtPct, fmtSigned } from "../lib/format";
import { isRecord, load, numRows, oneOf, save } from "../state/store";
import { useKept } from "../state/useMarket";
import { Card, Errors, Field, Note, Row, Seg, Select } from "../components/ui";

/** 对美元的示例报价(不是行情):中间价、点差(pips)、ATM 波动率 % */
const LEGS: Record<string, [mid: number, spread: number, vol: number]> = {
  EURUSD: [1.08, 1, 7.5], GBPUSD: [1.27, 2, 8], AUDUSD: [0.66, 1, 10], NZDUSD: [0.6, 2, 10.5], USDJPY: [155, 1, 10], USDCNH: [7.21, 4, 6],
  USDCNY: [7.2, 3, 5.5], USDHKD: [7.8, 2, 1], USDCHF: [0.88, 2, 7.5], USDCAD: [1.36, 2, 6], USDSGD: [1.34, 2, 5],
};
const CCYS = Object.keys(LEGS).map((p) => (p.endsWith("USD") ? p.slice(0, 3) : p.slice(3)));
const legOf = (ccy: string) => Object.keys(LEGS).find((p) => p.includes(ccy))!;
const pip = (quote: string) => (quote === "JPY" ? 0.01 : 0.0001);
/** 小数位:至少 5 位有效数字,JPY/CNY 这类 0.0464 的价位才分得出买卖价 */
const digits = (quote: string, mid: number) => (quote === "JPY" && !(mid < 10) ? 3 : mid > 0 ? Math.max(5, 4 - Math.floor(Math.log10(mid))) : 5);
interface Quote { bid: number; ask: number; vol: number }
interface Saved { base: string; quote: string; quotes: Record<string, Quote>; direct: Record<string, { bid: number; ask: number }>; own: Record<string, { rho: number; vx: number }> }
const KEY = "fx-cross-v1", EMPTY: Saved = { base: "EUR", quote: "CNH", quotes: {}, direct: {}, own: {} };
const parse = (r: unknown): Saved | null => isRecord(r) ? {
  base: oneOf(r.base, CCYS) ?? "EUR", quote: oneOf(r.quote, CCYS) ?? "CNH", quotes: numRows(r.quotes, ["bid", "ask", "vol"]), direct: numRows(r.direct, ["bid", "ask"]), own: numRows(r.own, ["rho", "vx"]),
} : null;
const start = (p: string): Quote => { const [mid, spread, vol] = LEGS[p], h = (spread / 2) * pip(p.slice(3)); return { bid: +(mid - h).toFixed(6), ask: +(mid + h).toFixed(6), vol }; };

export default function CrossRates() {
  const [boot] = useState(() => load(KEY, parse, EMPTY));
  const [base, setBase] = useState(boot.base), [quote, setQuote] = useState(boot.quote);
  const [quotes, setQuotes] = useState<Record<string, Quote>>(boot.quotes);
  const get = (p: string) => quotes[p] ?? start(p), put = (p: string, patch: Partial<Quote>) => setQuotes((q) => ({ ...q, [p]: { ...get(p), ...patch } }));
  const pa = legOf(base), pb = legOf(quote), qa = get(pa), qb = get(pb), pair = base + quote;
  const [direct, setDirect] = useState<Record<string, { bid: number; ask: number }>>(boot.direct);
  const dq = direct[pair] ?? { bid: NaN, ask: NaN };
  const [mode, setMode] = useKept<"vol" | "corr">("cross.mode", "vol"), [own, setOwn] = useState<Record<string, { rho: number; vx: number }>>(boot.own); // 相关系数和交叉盘 σ 各货币对分开记
  const { rho, vx } = own[pair] ?? { rho: 0.3, vx: NaN }, setRho = (v: number) => setOwn((o) => ({ ...o, [pair]: { rho: v, vx } })), setVx = (v: number) => setOwn((o) => ({ ...o, [pair]: { rho, vx: v } }));
  useEffect(() => save(KEY, { base, quote, quotes, direct, own }), [base, quote, quotes, direct, own]);

  const errs: string[] = [];
  if (base === quote) errs.push("左右两个货币不能相同");
  for (const [p, q] of [[pa, qa], [pb, qb]] as const) {
    if (!(q.bid > 0 && q.ask > 0)) errs.push(`${p} 的买价和卖价要为正`);
    else if (q.bid > q.ask) errs.push(`${p} 的买价高于卖价,是不是填反了`);
  }
  const two = (p: string, q: Quote): TwoWay => ({ base: p.slice(0, 3), quote: p.slice(3), bid: q.bid, ask: q.ask });
  const x = errs.length ? null : crossRate(two(pa, qa), two(pb, qb), base, quote);
  const hasDirect = dq.bid > 0 && dq.ask > 0, arb = x && hasDirect && dq.bid <= dq.ask ? triangular(x, dq) : null;
  const mid = x ? (x.bid + x.ask) / 2 : NaN, d = digits(quote, mid), unit = 10 ** (1 - d); // 1 pip = 倒数第二位

  const signs = crossSigns(two(pa, qa), two(pb, qb), base, quote), v1 = qa.vol / 100, v2 = qb.vol / 100, volOk = v1 > 0 && v2 > 0;
  const outVol = volOk && Math.abs(rho) <= 1 ? crossVol(signs, v1, v2, rho) : NaN, outRho = volOk && vx > 0 ? impliedCorr(signs, v1, v2, vx / 100) : NaN;
  const [vLo, vHi] = [Math.abs(v1 - v2), v1 + v2], volErrs: string[] = [];
  if (!volOk) volErrs.push("两条腿的波动率要填正数");
  if (mode === "vol" && !(Math.abs(rho) <= 1)) volErrs.push("相关系数要在 −1 到 1 之间");
  if (mode === "corr" && Number.isFinite(vx) && !(vx > 0)) volErrs.push(`${pair} 的波动率要填正数`);
  if (mode === "corr" && Math.abs(outRho) > 1) volErrs.push("三个波动率不相容:交叉盘 σ 超出了上面的范围");

  const leg = (p: string, q: Quote) => (
    <fieldset key={p} className="min-w-0">
      <legend className="mb-2 text-sm font-semibold text-cloud">{p.slice(0, 3)}/{p.slice(3)}</legend>
      <div className="grid grid-cols-2 gap-3">
        <Field label="买价 Bid" value={q.bid} onChange={(v) => put(p, { bid: v })} step={String(pip(p.slice(3)))} min={0} />
        <Field label="卖价 Ask" value={q.ask} onChange={(v) => put(p, { ask: v })} step={String(pip(p.slice(3)))} min={0} />
      </div>
    </fieldset>
  );
  const opts = CCYS.map((c) => ({ value: c, label: c }));

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="报价">
        <div className="mb-4 grid grid-cols-2 gap-3"><Select label="左边货币" value={base} onChange={setBase} options={opts} /><Select label="右边货币" value={quote} onChange={setQuote} options={opts} /></div>
        <div className="grid gap-4">{leg(pa, qa)}{pa !== pb && leg(pb, qb)}</div>
        <Errors items={errs} />
        <Note>两条腿都经过美元;初始数字是示例,不是行情。</Note>
      </Card>

      <Card title={`${base}/${quote} 合成价`}>
        <Row k="买价 / 卖价" v={x ? `${fmt(x.bid, d)} / ${fmt(x.ask, d)}` : "—"} tone="gold" />
        <Row k="点差" v={x ? `${fmt((x.ask - x.bid) / unit, 1)} pips` : "—"} />
        <Row k="点差占比" v={x ? `${fmt(((x.ask - x.bid) / mid) * 1e4, 2)} bp` : "—"} />
        <Row k="算法" v={base === quote ? "—" : crossFormula(signs, pa, pb)} />
        <Row k={`客户买 100 万 ${base}`} hint="付出" v={x ? `${fmt(x.ask * 1e6, 0)} ${quote}` : "—"} />
        <Row k={`客户卖 100 万 ${base}`} hint="收到" v={x ? `${fmt(x.bid * 1e6, 0)} ${quote}` : "—"} />
        <Note>两条腿各付一次点差,所以合成价比直接成交的主流交叉盘宽。</Note>
      </Card>

      <Card title="三角套利">
        <div className="grid grid-cols-2 gap-3">
          <Field label={`${base}/${quote} 直接买价`} value={dq.bid} onChange={(v) => setDirect((s) => ({ ...s, [pair]: { ...dq, bid: v } }))} step={unit.toFixed(d)} min={0} placeholder={x ? fmt(x.bid, d).replace(/,/g, "") : ""} />
          <Field label={`${base}/${quote} 直接卖价`} value={dq.ask} onChange={(v) => setDirect((s) => ({ ...s, [pair]: { ...dq, ask: v } }))} step={unit.toFixed(d)} min={0} placeholder={x ? fmt(x.ask, d).replace(/,/g, "") : ""} />
        </div>
        {hasDirect && dq.bid > dq.ask && <Errors items={["直接报价的买价高于卖价,是不是填反了"]} />}
        <div className="mt-2">
          <Row k="结论" v={arb ? (arb.dir === "buy-direct" ? "直接买、合成卖" : arb.dir === "sell-direct" ? "直接卖、合成买" : "没有机会") : "先填直接报价"} tone={arb?.dir ? "pos" : undefined} />
          <Row k={arb && !arb.dir ? "离套利还差" : "每单位利润"} v={arb ? `${fmt(Math.abs(arb.profit) / unit, 1)} pips` : "—"} />
          <Row k={`100 万 ${base}`} hint="未扣成本" v={arb?.dir ? `${fmtSigned(arb.profit * 1e6, 0)} ${quote}` : "—"} />
        </div>
        <Note>三笔要同时成交才锁得住;真实市场里这种价差多半是报价已经过时。</Note>
      </Card>

      <Card title="波动率与相关性">
        <Seg label="求什么" value={mode} onChange={setMode} className="mb-3" options={[{ value: "vol", label: "求交叉盘波动率" }, { value: "corr", label: "求隐含相关性" }]} />
        <div className="grid grid-cols-2 gap-3">
          <Field label={`${pa} σ`} value={qa.vol} onChange={(v) => put(pa, { vol: v })} step="0.1" suffix="%" min={0} />
          <Field label={`${pb} σ`} value={qb.vol} onChange={(v) => put(pb, { vol: v })} step="0.1" suffix="%" min={0} />
          {mode === "vol" ? <Field label="相关系数 ρ" value={rho} onChange={setRho} step="0.05" min={-1} max={1} /> : <Field label={`${pair} σ`} value={vx} onChange={setVx} step="0.1" suffix="%" min={0} placeholder={fmt(outVol * 100, 2)} />}
        </div>
        <div className="mt-2">
          {mode === "vol" ? <Row k={`${pair} σ`} v={fmtPct(outVol, 2)} tone="gold" /> : <Row k="隐含相关系数" v={fmt(outRho, 3)} tone={Math.abs(outRho) > 1 ? "neg" : "gold"} />}
          <Row k="交叉盘 σ 的可能范围" v={volOk ? `${fmtPct(vLo, 2)} 至 ${fmtPct(vHi, 2)}` : "—"} />
        </div>
        <Errors items={volErrs} />
        <Note>ρ 是 {pa} 与 {pb} 按各自报价方向的收益相关系数;同一期限的三个 ATM 才能放在一起比。</Note>
      </Card>
    </div>
  );
}
