/** 组合策略:预设或自定义多腿,净权利金、净希腊字母、盈亏平衡点、到期与今日损益曲线 */
import { useEffect, useMemo, useState } from "react";
import { useKept, useMarket } from "../state/useMarket";
import { isRecord, load, loadText, num, save } from "../state/store";
import { defaultDelta, pairConv, PAIRS } from "../lib/conventions";
import { marketErrors, type MarketState } from "../lib/marketState";
import { payoffCurve, payoffStats, preset, priceStrategy, valueCurve, type Leg, type PresetId } from "../lib/strategy";
import { pairSmile, type SmileModel } from "../lib/surface";
import type { CP } from "../lib/gk";
import { fmt, fmtPct, fmtSigned, plain, toTsv } from "../lib/format";
import { Btn, Card, Check, CopyBtn, Errors, Field, Note, RemoveBtn, Row, Select, type Tone } from "../components/ui";
import { Legend, LineChart } from "../components/chart";

interface LegRow { id: number; cp: CP; K: number; qty: number; sigmaPct: number } // sigmaPct 空着(NaN)= 跟着顶部的 σ
type Saved = Record<string, LegRow[]>; // 按货币对分开记:行权价量纲不同,切走再切回还是原来那组

const KEY = "fx-strategy-v2", KEY_V1 = "fx-strategy-legs-v1";
let nextId = 1;

const PRESETS: { id: PresetId; label: string }[] = [
  { id: "straddle", label: "跨式" }, { id: "strangle25", label: "25Δ 宽跨" }, { id: "rr25", label: "25Δ 风险逆转" },
  { id: "butterfly25", label: "25Δ 蝶式" }, { id: "seagull", label: "海鸥" },
];

function parseLegs(raw: unknown): LegRow[] | null {
  if (!Array.isArray(raw)) return null;
  const legs = raw.flatMap((x) => {
    if (!isRecord(x) || (x.cp !== "call" && x.cp !== "put")) return [];
    return [{ id: nextId++, cp: x.cp as CP, K: num(x.K) ?? NaN, qty: num(x.qty) ?? NaN, sigmaPct: num(x.sigmaPct) ?? NaN }]; // 清空的格子照样空着,由页面提示;悄悄少一条腿,合计就错了
  });
  return legs.length ? legs : null;
}
const smileOf = ({ pair, S, rd, rf, T, sigma, rr25, bf25 }: MarketState) => pairSmile(pair, { S, rd, rf, T, sigma, rr25, bf25 });
const presetLegs = (id: PresetId, m: MarketState, smile: SmileModel | null): Omit<LegRow, "id">[] => {
  const c = pairConv(m.pair);
  return preset(id, m, m.sigma, defaultDelta(c, m.T), c.atm, smile?.rows).map((l) => ({ cp: l.cp, K: +l.K.toFixed(c.spotPrecision), qty: l.qty, sigmaPct: NaN }));
};
const presetRows = (id: PresetId, m: MarketState, smile: SmileModel | null = null): LegRow[] => presetLegs(id, m, smile).map((l) => ({ id: nextId++, ...l }));
/** 现在这几条腿是不是按当前行情取的某个预设。行情变了、或手动改过,就不再是 */
const matchPreset = (rows: LegRow[], m: MarketState, smile: SmileModel | null): PresetId | undefined => PRESETS.find((p) => {
  const want = presetLegs(p.id, m, smile);
  return want.length === rows.length && want.every((w, i) => (["cp", "K", "qty", "sigmaPct"] as const).every((k) => Object.is(w[k], rows[i][k])));
})?.id;
const parseSaved = (r: unknown): Saved | null =>
  isRecord(r) ? Object.fromEntries(PAIRS.filter((p) => Array.isArray(r[p.symbol])).map((p) => [p.symbol, parseLegs(r[p.symbol]) ?? []])) : null;
function initial(m: MarketState): Saved {
  if (loadText(KEY) !== null) { const v2 = load<Saved>(KEY, parseSaved, {}); return v2[m.pair] ? v2 : { ...v2, [m.pair]: presetRows("straddle", m) }; }
  // v1 存档只在第一次读,且没记货币对:行权价都在即期附近才认作当前货币对的
  const v1 = load(KEY_V1, parseLegs, null);
  return { [m.pair]: v1?.every((l) => Math.abs(Math.log(l.K / m.S)) < 0.3) ? v1 : presetRows("straddle", m) };
}

const sign = (x: number | undefined): Tone | undefined => (!x || !Number.isFinite(x) ? undefined : x > 0 ? "pos" : "neg");

export default function StrategyBuilder() {
  const { mkt } = useMarket();
  const { S, rd, rf, T, sigma, rr25, bf25, notional } = mkt;
  const c = pairConv(mkt.pair), prec = c.spotPrecision;

  const [st, setSt] = useState<Saved>(() => initial(mkt));
  if (!(mkt.pair in st)) setSt({ ...st, [mkt.pair]: presetRows("straddle", mkt) });
  const rows = useMemo(() => st[mkt.pair] ?? [], [st, mkt.pair]);
  const setLegs = (f: (l: LegRow[]) => LegRow[]) => setSt((s) => ({ ...s, [mkt.pair]: f(s[mkt.pair] ?? []) }));
  const [useSmile, setUseSmile] = useKept("strategy.useSmile", false);
  const smile = useMemo(() => (useSmile ? smileOf(mkt) : null), [useSmile, mkt]);
  const active = useMemo(() => matchPreset(rows, mkt, smile), [rows, mkt, smile]);
  /** 正停在某个预设上时,行权价跟着换口径重取;手动改过的不动 */
  const toggle = (on: boolean) => { setUseSmile(on); if (active) setLegs(() => presetRows(active, mkt, on ? smileOf(mkt) : null)); };
  useEffect(() => save(KEY, Object.fromEntries(Object.entries(st).map(([p, legs]) => [p, legs.map(({ cp, K, qty, sigmaPct }) => ({ cp, K, qty, sigmaPct }))]))), [st]);

  const legs = useMemo((): Leg[] => rows.map((l) => ({ cp: l.cp, K: l.K, qty: l.qty, sigma: smile ? smile.vol(l.K) : Number.isFinite(l.sigmaPct) ? l.sigmaPct / 100 : sigma })), [rows, smile, sigma]);

  const errs = marketErrors(mkt);
  if (useSmile && errs.length === 0 && !smile) errs.push("微笑页的 RR/BF 推不出正常的微笑,先去那边修正");
  if (rows.length === 0) errs.push("至少要有一条腿");
  if (rows.some((l) => !(l.K > 0) || !Number.isFinite(l.qty))) errs.push("每条腿的行权价要为正,数量要填数字");
  else if (legs.some((l) => !(l.sigma > 0))) errs.push("每条腿的波动率要为正");
  const ok = errs.length === 0;

  const res = useMemo(() => (ok ? priceStrategy(legs, { S, rd, rf, T }) : null), [ok, legs, S, rd, rf, T]);
  const stats = useMemo(() => (ok ? payoffStats(legs, { S, rd, rf, T }) : null), [ok, legs, S, rd, rf, T]);
  const chart = useMemo(() => {
    if (!ok) return null;
    const m = { S, rd, rf, T }, reach = Math.max(3 * sigma * Math.sqrt(T), ...legs.map((l) => 1.5 * Math.abs(l.K / S - 1)));
    const pay = payoffCurve(legs, m, 161, Math.min(0.6, Math.max(0.02, reach))), xs = pay.map((p) => p.S), now = valueCurve(legs, m, xs);
    return { pay: pay.map((p): [number, number] => [p.S, p.pnl]), now: xs.map((x, i): [number, number] => [x, now[i]]) };
  }, [ok, legs, S, rd, rf, T, sigma]);

  const strikes = [...new Set(legs.map((l) => l.K))];
  const big = (x: number) => (x === Infinity ? "无上限" : x === -Infinity ? "无下限" : `${fmtSigned(x * notional, 0)} ${c.quote}`);
  const tsv = () => toTsv([
    ["方向", "类型", "行权价", "数量", "σ%", `单腿价(${c.quote}/1${c.base})`, "数量×价"],
    ...res!.legs.map(({ leg, r }) => [leg.qty >= 0 ? "买" : "卖", leg.cp === "call" ? "Call" : "Put", plain(leg.K, prec), leg.qty, plain(leg.sigma * 100, 4), plain(r.price, 6), plain(leg.qty * r.price, 6)]),
    ["合计", "", "", "", "", "", plain(res!.price, 6)],
  ]);

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card title="腿" className="lg:col-span-2" actions={<CopyBtn text={tsv} disabled={!res}>复制到 Excel</CopyBtn>}>
        <div role="group" aria-label="预设策略" className="mb-3 flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button key={p.id} type="button" aria-pressed={active === p.id} onClick={() => setLegs(() => presetRows(p.id, mkt, smile))}
              className={`rounded-md border px-2.5 py-1.5 text-xs font-semibold ${active === p.id ? "border-gold bg-gold/15 text-gold" : "border-line bg-panel2 text-slate2 hover:text-cloud"}`}>{p.label}</button>
          ))}
        </div>
        <ul className="grid gap-3">
          {rows.map((l, i) => {
            const upd = (patch: Partial<LegRow>) => setLegs((ls) => ls.map((x) => (x.id === l.id ? { ...x, ...patch } : x)));
            return (
              <li key={l.id} className="grid grid-cols-2 items-end gap-2 border-b border-line/50 pb-3 last:border-0 sm:grid-cols-[1fr_1.2fr_1fr_1fr_4.5rem_auto]">
                <Select label={`腿 ${i + 1}`} value={l.cp} onChange={(cp) => upd({ cp })} options={[{ value: "call", label: "Call" }, { value: "put", label: "Put" }]} />
                <Field label="行权价" value={l.K} onChange={(K) => upd({ K })} step={String(10 ** -prec)} min={0} />
                <Field label="数量(卖为负)" value={l.qty} onChange={(qty) => upd({ qty })} step="1" />
                {smile ? <div><div className="mb-1 text-xs text-slate2">σ(微笑)</div><div className="py-1.5 font-mono text-sm text-gold">{fmtPct(legs[i].sigma, 2)}</div></div>
                  : <Field label="σ %" value={l.sigmaPct} onChange={(sigmaPct) => upd({ sigmaPct })} step="0.1" min={0} placeholder={fmt(sigma * 100, 2)} />}
                <div className="min-w-0"><div className="mb-1 text-xs text-slate2">单腿价</div><div className="py-1.5 font-mono text-xs">{fmt(res?.legs[i]?.r.price ?? NaN, 5)}</div></div>
                <div className="justify-self-end"><RemoveBtn label={`删除腿 ${i + 1}`} onClick={() => setLegs((ls) => ls.filter((x) => x.id !== l.id))} /></div>
              </li>
            );
          })}
        </ul>
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
          <Btn onClick={() => setLegs((ls) => [...ls, { id: nextId++, cp: "call", K: +S.toFixed(prec), qty: 1, sigmaPct: NaN }])}>+ 加一条腿</Btn>
          <Check checked={useSmile} onChange={toggle}>各腿从微笑取 σ(RR {fmtPct(rr25, 2)},BF {fmtPct(bf25, 2)},在微笑页改)</Check>
        </div>
        <Errors items={errs} />
        <Note>{useSmile ? "25Δ 预设的行权价也用微笑页的锚点;" : "σ 空着就用顶部的 ATM σ,要和市场报价一致就勾选从微笑取;"}行权价不跟着行情动,行情变了再点一次预设才会重取。</Note>
        {smile && !smile.exact && <Note><b className="text-crimson">微笑页的 RR/BF 超出 SABR 能表达的形状,这里的波动率只是近似。</b></Note>}
      </Card>

      <Card title="合计">
        <Row k="净权利金" hint={res && res.price < 0 ? "收取" : "支付"} v={fmt(res?.price ?? NaN, 6)} tone="gold" />
        <Row k={`折 ${c.quote}`} hint={`名义 ${fmt(notional, 0)} ${c.base}`} v={fmt(res ? res.price * notional : NaN, 0)} tone="gold" />
        <Row k="盈亏平衡点" v={stats ? (stats.breakevens.length ? stats.breakevens.map((x) => fmt(x, prec)).join(" / ") : "无") : "—"} />
        <Row k="最大盈利" v={stats ? big(stats.maxGain) : "—"} tone={sign(stats?.maxGain)} />
        <Row k="最大亏损" v={stats ? big(stats.maxLoss) : "—"} tone={sign(stats?.maxLoss)} />
        <Row k="净 Delta" hint="即期" v={fmtPct(res?.deltaSpot ?? NaN, 2)} tone={sign(res?.deltaSpot)} />
        <Row k="净 Gamma" hint="每 1 外币" v={fmt(res?.gamma ?? NaN, 4)} tone={sign(res?.gamma)} />
        <Row k="净 Vega" hint="每 1% 波动率" v={fmt(res?.vegaPct ?? NaN, 6)} tone={sign(res?.vegaPct)} />
        <Row k="净 Theta" hint="每日历日" v={fmt(res?.thetaDay ?? NaN, 6)} tone={sign(res?.thetaDay)} />
        <Note>卖出腿的亏损可能远大于收到的权利金,先看“最大亏损”那一行。</Note>
      </Card>

      <Card title={`损益(${c.quote} / 1 ${c.base},已扣权利金)`} className="lg:col-span-3">
        {chart && (
          <>
            <Legend items={[{ color: "gold", label: "到期" }, { color: "steel", label: "今天", dash: true }]} />
            <LineChart label="组合到期损益与今日损益随即期变化" height={300} includeZero signedFill
              series={[{ pts: chart.pay, color: "gold", label: "到期" }, { pts: chart.now, color: "steel", dash: true, label: "今天" }]}
              marks={[{ x: S, label: `S ${fmt(S, prec)}`, color: "cloud" }, ...strikes.map((k) => ({ x: k, label: `K ${fmt(k, prec)}`, color: "steel" as const }))]}
              xFmt={(x) => fmt(x, Math.min(prec, 3))} yFmt={(y) => fmt(y, S > 20 ? 2 : 4)} />
          </>
        )}
      </Card>
    </div>
  );
}
