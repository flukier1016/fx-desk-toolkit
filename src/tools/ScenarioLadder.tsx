/** 情景矩阵:即期 × 波动率双向冲击,每格按 GK 全重估 */
import { useEffect, useMemo, useState } from "react";
import { autoVolStep, ladder, pick, type Metric } from "../lib/ladder";
import type { CP } from "../lib/gk";
import { useMarket, usePairParam } from "../state/useMarket";
import { isRecord, load, num, oneOf, save } from "../state/store";
import { pairConv } from "../lib/conventions";
import { marketErrors } from "../lib/marketState";
import { decimals, fmt, fmtPct, fmtSigned, plain, toTsv } from "../lib/format";
import { Btn, Card, CopyBtn, Errors, Field, Note, Scroll, Seg, Select } from "../components/ui";

const KEY = "fx-scenario-ladder-v2", KEY_V1 = "fx-scenario-ladder-v1";
const METRICS: { value: Metric; label: string; d: number }[] = [
  { value: "pnl", label: "损益", d: 0 }, { value: "price", label: "价格", d: 5 }, { value: "deltaSpot", label: "Delta 即期", d: 4 },
  { value: "gamma", label: "Gamma", d: 4 }, { value: "vegaPct", label: "Vega(每 1% 波动率)", d: 5 }, { value: "thetaDay", label: "Theta(每日历日)", d: 6 },
];
const IDS = METRICS.map((m) => m.value);

interface Saved { cp: CP; metric: Metric; spotStepPct: number; spotN: number; volStepPts: number | null; volN: number } // 波动率档距 null = 跟着 σ 走
const DEFAULTS: Saved = { cp: "call", metric: "pnl", spotStepPct: 0.5, spotN: 9, volStepPts: null, volN: 5 };
const parse = (r: unknown): Saved | null => isRecord(r) ? {
  cp: oneOf(r.cp, ["call", "put"]) ?? DEFAULTS.cp, metric: oneOf(r.metric, IDS) ?? DEFAULTS.metric,
  spotStepPct: num(r.spotStepPct) ?? DEFAULTS.spotStepPct, spotN: num(r.spotN) ?? DEFAULTS.spotN,
  volStepPts: num(r.volStepPts), volN: num(r.volN) ?? DEFAULTS.volN,
} : null;
/** v1 总把默认的 1 存进去,分不出是不是自己填的,一律当没填 */
const parseV1 = (r: unknown): Saved | null => { const x = parse(r); return x && { ...x, volStepPts: x.volStepPts === 1 ? null : x.volStepPts }; };

const half = (n: number, max: number) => Math.min(max, Math.max(1, Math.floor(n / 2)));

export default function ScenarioLadder() {
  const { mkt } = useMarket();
  const { S, rd, rf, sigma, T, notional } = mkt;
  const c = pairConv(mkt.pair), prec = c.spotPrecision;

  const [s, setS] = useState<Saved>(() => load(KEY, parse, load(KEY_V1, parseV1, DEFAULTS)));
  const set = (patch: Partial<Saved>) => setS((x) => ({ ...x, ...patch }));
  useEffect(() => save(KEY, s), [s]);
  const [K, setK] = usePairParam("ladder.K", (m) => m.S);

  const hs = half(s.spotN, 10), hv = half(s.volN, 6), volStep = s.volStepPts ?? autoVolStep(sigma);
  const errs = marketErrors(mkt);
  if (!(K > 0)) errs.push("行权价 K 要填正数");
  if (!(s.spotStepPct > 0 && volStep > 0 && s.spotN >= 3 && s.volN >= 3)) errs.push("档距要为正,档数至少 3");
  else {
    if ((hs * s.spotStepPct) / 100 >= 1) errs.push("即期下跌幅度到了 100%,缩小档距或档数");
    if ((hv * volStep) / 100 >= sigma) errs.push(`波动率最低档会到 0 以下,σ 只有 ${fmtPct(sigma, 1)},缩小档距或档数`);
  }
  const ok = errs.length === 0;

  const grid = useMemo(() => {
    if (!ok) return null;
    const spot = Array.from({ length: 2 * hs + 1 }, (_, i) => ((i - hs) * s.spotStepPct) / 100);
    const vol = Array.from({ length: 2 * hv + 1 }, (_, i) => ((hv - i) * volStep) / 100);
    const cells = ladder({ cp: s.cp, base: { S, K, rd, rf, sigma, T }, spotShocks: spot, volShocks: vol, notional });
    return { spot, vol, cells, max: Math.max(...cells.flat().map((x) => Math.abs(pick(x, s.metric)))) };
  }, [ok, hs, hv, volStep, s, S, K, rd, rf, sigma, T, notional]);

  const def = METRICS.find((m) => m.value === s.metric)!;
  const vd = Math.max(decimals(sigma * 100), decimals(volStep)), sd = decimals(s.spotStepPct); // σ 那一列、即期那一行的小数位
  const show = (v: number) => (s.metric === "pnl" ? fmtSigned(v, def.d) : fmt(v, def.d));
  const heat = (v: number) => {
    if (s.metric !== "pnl" || !grid || !(grid.max > 0) || v === 0) return undefined;
    return `color-mix(in srgb, var(--color-${v > 0 ? "forest" : "crimson"}) ${(6 + 34 * Math.abs(v / grid.max)).toFixed(0)}%, transparent)`;
  };
  const tsv = () => toTsv([
    ["σ\\S", ...grid!.spot.map((d) => plain(S * (1 + d), prec))],
    ...grid!.cells.map((row, i) => [`${plain((sigma + grid!.vol[i]) * 100, vd)}%`, ...row.map((x) => plain(pick(x, s.metric), def.d))]),
  ]);

  return (
    <div className="grid gap-4">
      <Card title="设置">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <div className="col-span-2 flex items-end gap-2">
            <div className="min-w-0 flex-1"><Field label="行权价 K" value={K} onChange={setK} step={String(10 ** -prec)} min={0} /></div>
            <Btn onClick={() => setK(+S.toFixed(prec))}>= 即期</Btn>
          </div>
          <div className="col-span-2 self-end"><Seg label="期权方向" value={s.cp} onChange={(cp) => set({ cp })} options={[{ value: "call", label: "Call" }, { value: "put", label: "Put" }]} /></div>
          <Field label="即期档距" value={s.spotStepPct} onChange={(v) => set({ spotStepPct: v })} step="0.1" suffix="%" min={0} />
          <Field label="即期档数(奇数)" value={s.spotN} onChange={(v) => set({ spotN: v })} step="2" min={3} max={21} />
          <Field label="波动率档距" value={volStep} onChange={(v) => set({ volStepPts: v })} step={volStep < 1 ? "0.05" : "0.5"} suffix="%" min={0} />
          <Field label="波动率档数(奇数)" value={s.volN} onChange={(v) => set({ volN: v })} step="2" min={3} max={13} />
        </div>
        <Errors items={errs} />
      </Card>

      <Card title={s.metric === "pnl" ? `损益(${c.quote},名义 ${fmt(notional, 0)} ${c.base})` : `${def.label}(每 1 ${c.base})`}
        actions={<><Select label={<span className="sr-only">指标</span>} value={s.metric} onChange={(metric) => set({ metric })} options={METRICS} /><CopyBtn text={tsv} disabled={!grid}>复制到 Excel</CopyBtn></>}>
        {grid && (
          <Scroll label="情景矩阵">
            <table aria-label="情景矩阵" className="w-full border-collapse text-right font-mono text-xs">
              <thead>
                <tr>
                  <th scope="col" className="sticky left-0 bg-panel px-2 py-1 text-left font-normal text-slate2">σ \ S</th>
                  {grid.spot.map((d) => (
                    <th key={d} scope="col" className={`px-2 py-1 font-normal ${d === 0 ? "text-gold" : "text-slate2"}`}>
                      <div>{fmt(S * (1 + d), prec)}</div><div className="text-[11px] text-mute">{fmtSigned(d * 100, sd)}%</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grid.cells.map((row, i) => (
                  <tr key={grid.vol[i]} className="border-t border-line/40">
                    <th scope="row" className={`sticky left-0 bg-panel px-2 py-1 text-left font-normal ${grid.vol[i] === 0 ? "text-gold" : "text-slate2"}`}>
                      <div>{fmtPct(sigma + grid.vol[i], vd)}</div><div className="text-[11px] text-mute">{fmtSigned(grid.vol[i] * 100, vd)}</div>
                    </th>
                    {row.map((x) => {
                      const v = pick(x, s.metric), base = x.dS === 0 && x.dVol === 0;
                      return <td key={x.dS} className="whitespace-nowrap px-2 py-1 text-cloud" style={{ background: heat(v), boxShadow: base ? "inset 0 0 0 1.5px var(--color-gold)" : undefined }}>{show(v)}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        )}
        <Note>横看一行是 delta 和 gamma,竖看一列是 vega;金框是当前市场,每格都重新定价,不是泰勒近似。</Note>
      </Card>
    </div>
  );
}
