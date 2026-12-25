/** 微笑曲线:ATM / RR / BF 三点(可加 10Δ)→ 锚点行权价 → SABR 与 PCHIP 两条插值 */
import { useMemo } from "react";
import { pchip, smileNodes, type SmileQuotes } from "../lib/smile";
import { buildSmile } from "../lib/surface";
import { strikeFromDelta, type DeltaConv } from "../lib/gk";
import { useKept, useMarket } from "../state/useMarket";
import { marketErrors, PRICING, type MarketState } from "../lib/marketState";
import { ATM_LABEL, BF_LABEL, CONV_LABEL, CONVS, defaultDelta, pairConv, type AtmConv, type BfConv } from "../lib/conventions";
import { fmt, fmtPct, fmtSigned } from "../lib/format";
import { Card, Check, Errors, Field, Note, Row, Seg, Select } from "../components/ui";
import { Legend, LineChart } from "../components/chart";

const DELTA_TICKS = [[0.1, "10ΔC"], [0.25, "25ΔC"], [0.5, "ATM"], [0.75, "25ΔP"], [0.9, "10ΔP"]].map(([x, label]) => ({ x: x as number, label: label as string }));

export default function SmileBuilder() {
  const { mkt, setMkt } = useMarket();
  const c = pairConv(mkt.pair), prec = c.spotPrecision;
  const { S, rd, rf, T, sigma, rr25, bf25, rr10, bf10 } = mkt;

  const [use10, setUse10] = useKept("smile.use10", false);
  const [axis, setAxis] = useKept<"K" | "delta">("smile.axis", "K");
  const [picked, setPicked] = useKept<{ pair: string; conv?: DeltaConv; atm?: AtmConv; bf?: BfConv }>("smile.picked", { pair: mkt.pair });
  const own = defaultDelta(c, T), mine = picked.pair === mkt.pair ? picked : { pair: mkt.pair }; // 没手动选过就跟着货币对的惯例
  const conv = mine.conv ?? own, atm = mine.atm ?? c.atm, bf = mine.bf ?? c.bf;

  const model = useMemo(() => buildSmile({ S, rd, rf, T, sigma, rr25, bf25, rr10, bf10 }, conv, use10, atm, bf), [S, rd, rf, T, sigma, rr25, bf25, rr10, bf10, conv, use10, atm, bf]);
  const errs = marketErrors(mkt, [...PRICING, "rr25", "bf25", ...(use10 ? (["rr10", "bf10"] as const) : [])]);
  if (errs.length === 0 && !model) errs.push("这组报价推不出正常的微笑:翼波动率为负,或行权价次序颠倒");
  const has10 = use10 && Number.isFinite(model?.bf10);
  if (errs.length === 0 && use10 && !has10) errs.push("10Δ 报价推不出正常的两翼:波动率为负,或 10Δ 行权价跑到 25Δ 里面;图上只画 25Δ 以内");

  const view = useMemo(() => {
    if (!model) return null;
    const q: SmileQuotes = { atm: sigma, rr25, bf25: model.bf25, ...(has10 ? { rr10, bf10: model.bf10 } : {}) };
    const nodes = smileNodes(q), f = pchip(nodes.map((n) => n.xCallDelta), nodes.map((n) => n.sigma));
    // 同一条 σ(Δ) 画到行权价轴上:每个 Δ 用该处的 σ 反解行权价。25Δ 之外没有报价,PCHIP 只画到最外侧锚点
    const [x0, x1] = [nodes[0].xCallDelta, nodes[nodes.length - 1].xCallDelta];
    const byDelta = Array.from({ length: 81 }, (_, i) => { const x = x0 + ((x1 - x0) * i) / 80; return { x, s: f(x) }; });
    const byK = byDelta.map(({ x, s }): [number, number] => {
      const call = x <= 0.5; // x 是看涨等价 delta;虚值看跌一侧用看跌 delta 1−x 反解更稳
      return [strikeFromDelta(call ? "call" : "put", call ? x : 1 - x, S, rd, rf, s, T, conv), s];
    }).filter(([k]) => Number.isFinite(k)).sort((a, b) => a[0] - b[0]);
    const w = 3 * sigma * Math.sqrt(T), ks = Array.from({ length: 121 }, (_, i) => model.F * Math.exp(-w + (2 * w * i) / 120));
    return { byDelta: byDelta.map(({ x, s }): [number, number] => [x, s]), byK, sabrK: ks.map((k): [number, number] => [k, model.vol(k)]), nodes };
  }, [model, sigma, rr25, rr10, has10, S, rd, rf, T, conv]);

  const pctField = (label: string, key: keyof MarketState, step = "0.05") => (
    <Field label={label} suffix="%" step={step} value={+((mkt[key] as number) * 100).toFixed(6)} onChange={(v) => setMkt({ [key]: v / 100 })} />
  );
  const p = model?.sabr, rows = (model?.rows ?? []).filter((r) => Number.isFinite(r.strike)).sort((a, b) => a.strike - b.strike);

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="报价">
        <div className="grid grid-cols-3 gap-3">
          {pctField("ATM σ", "sigma", "0.1")}{pctField("25Δ RR", "rr25")}{pctField("25Δ BF", "bf25")}
          {use10 && <>{pctField("10Δ RR", "rr10")}{pctField("10Δ BF", "bf10")}</>}
        </div>
        <div className="mt-3 grid gap-3">
          <Check checked={use10} onChange={setUse10}>加入 10Δ 报价</Check>
          <div className="grid gap-3 sm:grid-cols-3">
            <Select label="Delta 约定" value={conv} onChange={(v) => setPicked({ ...mine, conv: v })} options={CONVS.map((v) => ({ value: v, label: CONV_LABEL[v] + (v === own ? "(常用)" : "") }))} />
            <Select label="ATM 口径" value={atm} onChange={(v) => setPicked({ ...mine, atm: v })} options={(["dns", "atmf"] as const).map((v) => ({ value: v, label: ATM_LABEL[v] + (v === c.atm ? "(常用)" : "") }))} />
            <Select label="BF 口径" value={bf} onChange={(v) => setPicked({ ...mine, bf: v })} options={(["market", "smile"] as const).map((v) => ({ value: v, label: BF_LABEL[v] + (v === c.bf ? "(常用)" : "") }))} />
          </div>
        </div>
        <Errors items={errs} />
        <Note>RR = 25Δ 看涨 σ 减 25Δ 看跌 σ;报价全站共用,其他页按该货币对的常用约定取 σ。</Note>
      </Card>

      <Card title="SABR 校准(β = 1)">
        <Row k="α" hint="整体水平" v={fmt((p?.alpha ?? NaN) * 100, 3) + "%"} />
        <Row k="ρ" hint="偏斜,与 RR 同号" v={fmtSigned(p?.rho ?? NaN, 4)} />
        <Row k="ν" hint="弯曲程度" v={fmt(p?.nu ?? NaN, 4)} />
        <Row k="三点误差" v={model ? (model.exact ? "精确复现" : `RMSE ${fmt(model.rmse * 1e4, 1)} bp`) : "—"} tone={model ? (model.exact ? "pos" : "neg") : undefined} />
        <Row k={use10 ? "25Δ 两翼均值 − ATM" : "两翼均值 − ATM"} hint={bf === "market" ? "由市场宽跨换算" : "即 BF 报价"} v={fmtPct(model?.bf25 ?? NaN, 3)} />
        {use10 && <Row k="10Δ 两翼均值 − ATM" v={fmtPct(model?.bf10 ?? NaN, 3)} />}
        <Row k="远期 F" v={fmt(model?.F ?? NaN, prec + 1)} />
        <Note>{model && !model.exact ? "这组 RR/BF 超出 SABR 能表达的形状,曲线只是最接近的近似。" : "用 ATM 和两个 25Δ 行权价校准;10Δ 不参与,只用来看外推偏差。"}</Note>
      </Card>

      <Card title="微笑" className="md:col-span-2" actions={<Seg label="横轴" value={axis} onChange={setAxis} options={[{ value: "K", label: "按行权价" }, { value: "delta", label: "按 Delta" }]} />}>
        {view && model && (axis === "K" ? (
          <>
            <Legend items={[{ color: "gold", label: "SABR" }, { color: "steel", label: "PCHIP(在 Delta 上插值)", dash: true }]} />
            <LineChart label="波动率随行权价变化,SABR 与 PCHIP 两条插值" height={300}
              series={[{ pts: view.sabrK, color: "gold", label: "SABR" }]} overlays={[{ pts: view.byK, color: "steel", dash: true }]}
              marks={[{ x: model.F, label: `F ${fmt(model.F, prec)}`, color: "slate2" }]}
              dots={rows.map((r) => ({ x: r.strike, y: r.sigma, label: r.label, color: r.label.startsWith("10") ? "plum" as const : "gold" as const }))}
              xFmt={(x) => fmt(x, Math.min(prec, 3))} yFmt={(y) => fmtPct(y, 2)} />
          </>
        ) : (
          <LineChart label="波动率随 Delta 变化,左侧为看涨翼" height={300}
            series={[{ pts: view.byDelta, color: "gold" }]} xTicks={DELTA_TICKS.filter((t) => has10 || (t.x >= 0.25 && t.x <= 0.75))}
            dots={view.nodes.map((n) => ({ x: n.xCallDelta, y: n.sigma, label: fmtPct(n.sigma, 2), color: "gold" }))}
            xFmt={(x) => (x <= 0.5 ? `${fmt(x * 100, 0)}ΔC` : `${fmt((1 - x) * 100, 0)}ΔP`)} yFmt={(y) => fmtPct(y, 2)} xTitle="看涨等价 delta:左侧高行权价,右侧低行权价" />
        ))}
      </Card>

      <Card title="锚点行权价" className="md:col-span-2">
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="锚点行权价,可横向滚动">
          <table aria-label="锚点行权价" className="w-full min-w-[22rem] text-right text-sm">
            <thead>
              <tr className="border-b border-line text-xs text-slate2">
                {["锚点", "行权价 K", "距远期", "锚点 σ", "SABR σ", "差(bp)"].map((h, i) => <th key={h} scope="col" className={`py-1.5 font-normal ${i ? "pl-3" : "text-left"}`}>{h}</th>)}
              </tr>
            </thead>
            <tbody className="font-mono">
              {rows.map((r) => {
                const sv = model!.vol(r.strike);
                return (
                  <tr key={r.label} className="border-b border-line/50 last:border-0">
                    <th scope="row" className={`py-1.5 text-left font-normal ${r.label === "ATM" ? "text-gold" : "text-cloud"}`}>{r.label}</th>
                    <td className="py-1.5 pl-3">{fmt(r.strike, prec)}</td>
                    <td className="py-1.5 pl-3 text-slate2">{fmtSigned((r.strike / model!.F - 1) * 100, 2)}%</td>
                    <td className="py-1.5 pl-3">{fmtPct(r.sigma, 3)}</td>
                    <td className="py-1.5 pl-3">{fmtPct(sv, 3)}</td>
                    <td className="py-1.5 pl-3 text-slate2">{fmtSigned((sv - r.sigma) * 1e4, 1)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
