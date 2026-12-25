/** 掉期点与 CIP(抵补利率平价):由利差推远期,由市场掉期点反推隐含利率与交叉货币基差 */
import { useMemo } from "react";
import { contToSimple, forwardRate, fxBasis, impliedRd, impliedRf, simpleToCont, swapPoints } from "../lib/cip";
import { useKept, useMarket, usePairParam } from "../state/useMarket";
import { mmBasis, pairConv, TENORS, type DayBasis } from "../lib/conventions";
import { marketErrors } from "../lib/marketState";
import { fmt, fmtPct, fmtSigned } from "../lib/format";
import { Card, Errors, Field, Note, Row, Seg, Select, type Tone } from "../components/ui";
import { LineChart } from "../components/chart";

const BASIS: { value: DayBasis; label: string }[] = [{ value: "ACT/360", label: "ACT/360" }, { value: "ACT/365", label: "ACT/365" }];
const toneOf = (v: number): Tone | undefined => (!Number.isFinite(v) || Math.abs(v) < 1e-9 ? undefined : v > 0 ? "pos" : "neg");

export default function CipCalc() {
  const { mkt, setMkt } = useMarket();
  const { S, rd, rf, T } = mkt;
  const c = pairConv(mkt.pair), prec = c.spotPrecision, days = T * 365;
  const errs = marketErrors(mkt, ["S", "rd", "rf", "T"]), ok = errs.length === 0;

  const F = forwardRate(S, rd, rf, T, "continuous"), pts = swapPoints(S, F, c.pipFactor);

  const [mode, setMode] = useKept<"points" | "F">("cip.mode", "points");
  const [quoteStyle, setStyle] = useKept<"cont" | "mm">("cip.style", "mm");
  const [mktPts, setMktPts] = usePairParam(`cip.points.${T}`, () => NaN); // 市场价只属于填它时的那个期限,换了期限就空着
  const [mktF, setMktF] = usePairParam(`cip.F.${T}`, () => NaN);
  const [picked, pick] = useKept<Record<string, DayBasis>>("cip.basis", {}); // 天数基准跟着币种走,没改过就用该币种的惯例
  const basisOf = (ccy: string) => picked[ccy] ?? mmBasis(ccy), bd = basisOf(c.quote), bf = basisOf(c.base);

  const typed = mode === "points" ? mktPts : mktF, given = Number.isFinite(typed);
  const Fm = !given ? F : mode === "points" ? S + mktPts / c.pipFactor : mktF;
  const show = (r: number, b: DayBasis) => (quoteStyle === "cont" ? r : contToSimple(r, days, b));
  const iRd = impliedRd(S, Fm, rf, T, "continuous"), iRf = impliedRf(S, Fm, rd, T, "continuous");
  const { leg } = fxBasis(S, Fm, rd, rf, T, c.quote);
  const basis = leg === "dom" ? show(iRd, bd) - show(rd, bd) : show(iRf, bf) - show(rf, bf);
  const legCcy = leg === "dom" ? c.quote : c.base;

  const curve = useMemo((): [number, number][] => {
    const max = Math.max(1, Math.min(T * 1.25, 10));
    return Array.from({ length: 61 }, (_, i) => { const t = (max * i) / 60; return [t, swapPoints(S, forwardRate(S, rd, rf, t, "continuous"), c.pipFactor)]; });
  }, [S, rd, rf, T, c.pipFactor]);
  const xMax = curve[curve.length - 1][0];
  const ticks = TENORS.filter((t) => ["3M", "6M", "9M", "1Y"].includes(t.label)).map((t) => ({ x: t.days / 365, label: t.label }));

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="理论远期">
        <Errors items={errs} />
        <Row k="远期 F" hint="S·e^((rd−rf)T)" v={fmt(F, prec + 1)} tone="gold" />
        <Row k="掉期点" hint={pts < 0 ? `${c.base} 贴水` : pts > 0 ? `${c.base} 升水` : undefined} v={`${fmtSigned(pts, 1)} pips`} tone={toneOf(pts)} />
        <Row k="掉期点年化" hint="(F/S − 1) × 365/天数" v={fmtPct((F / S - 1) / T, 3)} />
        <Row k={`利差 ${c.quote} − ${c.base}`} hint="连续复利" v={fmtPct(rd - rf, 3)} tone={toneOf(rd - rf)} />
        <Row k="期限" v={`${fmt(days, 0)} 天`} />
      </Card>

      <Card title="由市场价反推">
        <Seg label="输入方式" value={mode} onChange={setMode} className="mb-3" options={[{ value: "points", label: "市场掉期点" }, { value: "F", label: "市场远期" }]} />
        {mode === "points"
          ? <Field label={`${fmt(days, 0)} 天的市场掉期点(留空 = 理论值)`} value={mktPts} onChange={setMktPts} step="1" suffix="pips" placeholder={fmt(pts, 1)} />
          : <Field label={`${fmt(days, 0)} 天的市场远期(留空 = 理论值)`} value={mktF} onChange={setMktF} step={String(10 ** -prec)} min={0} placeholder={fmt(F, prec + 1)} />}
        <Errors items={ok && given && !(Fm > 0) ? ["市场远期要为正"] : []} />
        <Seg label="利率口径" value={quoteStyle} onChange={setStyle} className="my-3" options={[{ value: "mm", label: "货币市场单利" }, { value: "cont", label: "连续复利" }]} />
        <Row k={`隐含 ${c.quote} 利率`} hint={`给定 ${c.base}${quoteStyle === "mm" ? ` · ${bd}` : ""}`} v={fmtPct(show(iRd, bd), 3)} tone="gold" />
        <Row k={`隐含 ${c.base} 利率`} hint={`给定 ${c.quote}${quoteStyle === "mm" ? ` · ${bf}` : ""}`} v={fmtPct(show(iRf, bf), 3)} tone="gold" />
        <Row k="交叉货币基差" hint={`报在 ${legCcy} 一侧`} v={`${fmtSigned(basis * 1e4, 1)} bp`} tone={toneOf(basis)} />
        <Row k="市场 − 理论" v={`${fmtSigned((Fm - F) * c.pipFactor, 1)} pips`} tone={toneOf(Fm - F)} />
        <Note>{c.base === "USD" || c.quote === "USD" ? "基差为负:用掉期借美元比直接借更贵。" : `基差 = 掉期隐含的 ${legCcy} 利率减去 ${legCcy} 利率。`}</Note>
      </Card>

      <Card title="货币市场利率" className="md:col-span-2">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Field label={`${c.quote} 单利 ${fmt(days, 0)} 天`} suffix="%" step="0.01" value={+(contToSimple(rd, days, bd) * 100).toFixed(6)} onChange={(v) => setMkt({ rd: simpleToCont(v / 100, days, bd) })} />
          <Select label={`${c.quote} 天数基准`} value={bd} onChange={(v) => pick({ ...picked, [c.quote]: v })} options={BASIS} />
          <Field label={`${c.base} 单利 ${fmt(days, 0)} 天`} suffix="%" step="0.01" value={+(contToSimple(rf, days, bf) * 100).toFixed(6)} onChange={(v) => setMkt({ rf: simpleToCont(v / 100, days, bf) })} />
          <Select label={`${c.base} 天数基准`} value={bf} onChange={(v) => pick({ ...picked, [c.base]: v })} options={BASIS} />
        </div>
        <Note>在这里按存款报价填,会换算成连续复利写进顶部参数栏,全站用同一个远期。</Note>
      </Card>

      <Card title="掉期点随期限" className="md:col-span-2">
        {ok && (
          <LineChart
            label="理论掉期点随期限变化的曲线" series={[{ pts: curve, color: "gold", label: "理论" }]} includeZero height={240}
            marks={T <= xMax ? [{ x: T, label: `当前 ${fmt(days, 0)} 天`, color: "steel" }] : []}
            dots={T <= xMax ? [{ x: T, y: pts, color: "gold", label: given ? undefined : `${fmt(pts, 1)}` }, ...(given ? [{ x: T, y: (Fm - S) * c.pipFactor, color: "crimson" as const, label: `市场 ${fmt((Fm - S) * c.pipFactor, 1)}` }] : [])] : []}
            xFmt={(x) => `${fmt(x * 365, 0)} 天`} yFmt={(y) => fmt(y, Math.abs(pts) < 20 ? 1 : 0)} xTicks={xMax === 1 ? ticks : undefined} yTitle="pips"
          />
        )}
      </Card>
    </div>
  );
}
