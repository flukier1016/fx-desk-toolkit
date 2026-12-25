/** GK 定价器:Garman-Kohlhagen 欧式外汇期权的价格、全套希腊字母、隐含波动率反推与 S 敏感性曲线。
 *  市场参数(S/rd/rf/σ/T/名义)取自全局 MarketBar,本工具只留 K 与 Call/Put。
 */
import { useMemo } from "react";
import { gk, vanna, volga, impliedVol, deltaIn, type CP, type GKInputs } from "../lib/gk";
import { useKept, useMarket, usePairParam } from "../state/useMarket";
import { CONV_LABEL, pairConv, defaultDelta } from "../lib/conventions";
import { marketErrors } from "../lib/marketState";
import { fmt, fmtPct } from "../lib/format";
import { Btn, Card, Errors, Field, FlashBtn, Row, Note, Seg } from "../components/ui";
import { LineChart } from "../components/chart";

type Metric = "price" | "delta" | "gamma" | "vega";
const METRICS: { value: Metric; label: string }[] = [
  { value: "price", label: "价格" }, { value: "delta", label: "Delta" }, { value: "gamma", label: "Gamma" }, { value: "vega", label: "Vega" },
];

export default function GKPricer() {
  const { mkt, setMkt } = useMarket();
  const conv = pairConv(mkt.pair), prec = conv.spotPrecision;
  const { S, rd, rf, sigma, T, notional } = mkt;
  const dConv = defaultDelta(conv, T);

  const [cp, setCp] = useKept<CP>("gk.cp", "call");
  const [K, setK] = usePairParam("gk.K", (m) => m.S);
  const [metric, setMetric] = useKept<Metric>("gk.metric", "price");

  const inp: GKInputs = useMemo(() => ({ S, K, rd, rf, sigma, T }), [S, K, rd, rf, sigma, T]);
  const errs = marketErrors(mkt);
  if (!(K > 0)) errs.push("行权价 K 要填正数");
  const ok = errs.length === 0;
  const g = useMemo(() => (ok ? gk(cp, inp) : null), [ok, cp, inp]);
  const n = (x: number | null | undefined, d: number) => fmt(x ?? NaN, d);

  const [ivPrice, setIvPrice] = usePairParam("gk.iv", () => NaN);
  const iv = useMemo(() => impliedVol(cp, ivPrice, S, K, rd, rf, T), [ivPrice, cp, S, K, rd, rf, T]);
  const ivAsked = Number.isFinite(ivPrice) && [S, K, T].every((x) => x > 0) && Number.isFinite(rd + rf);

  // 画到现价上下 4 个标准差,最窄 4%、最宽 60%
  const pts = useMemo((): [number, number][] => {
    if (!ok) return [];
    const width = Math.min(0.6, Math.max(0.04, 4 * sigma * Math.sqrt(T)));
    return Array.from({ length: 121 }, (_, i) => {
      const s = S * (1 - width + (2 * width * i) / 120), r = gk(cp, { ...inp, S: s });
      return [s, metric === "price" ? r.price : metric === "delta" ? deltaIn(dConv, r) : metric === "gamma" ? r.gamma : r.vegaPct];
    });
  }, [ok, cp, inp, S, sigma, T, metric, dConv]);
  const yNow = g ? (metric === "price" ? g.price : metric === "delta" ? deltaIn(dConv, g) : metric === "gamma" ? g.gamma : g.vegaPct) : NaN;
  const yd = metric === "price" || metric === "vega" ? 4 : 3;

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="合约">
        <Seg label="期权方向" value={cp} onChange={setCp} className="mb-3"
          options={[{ value: "call", label: `Call 买 ${conv.base}` }, { value: "put", label: `Put 卖 ${conv.base}` }]} />
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1"><Field label="行权价 K" value={K} onChange={setK} step={String(10 ** -prec)} min={0} /></div>
          <Btn onClick={() => setK(+S.toFixed(prec))} title="行权价设为即期">= 即期</Btn>
          <Btn onClick={() => g && setK(+g.forward.toFixed(prec))} disabled={!g} title="行权价设为远期(ATMF)">= 远期</Btn>
        </div>
        <Errors items={errs} />
        <Note>1 {conv.base} = S {conv.quote};价格以 {conv.quote} 计、每 1 {conv.base} 名义,利率为连续复利。</Note>
      </Card>

      <Card title="价格">
        <Row k="期权价" hint={`${conv.quote} / 1 ${conv.base}`} v={n(g?.price, 6)} tone="gold" />
        <Row k="占即期" hint={`${conv.base}% 权利金`} v={fmtPct(g ? g.price / S : NaN, 4)} />
        <Row k={`总价 ${conv.quote}`} hint={`名义 ${fmt(notional, 0)} ${conv.base}`} v={n(g ? g.price * notional : NaN, 2)} tone="gold" />
        <Row k="远期" v={n(g?.forward, prec)} />
        <Row k="d1 / d2" v={`${n(g?.d1, 4)} / ${n(g?.d2, 4)}`} />
      </Card>

      <Card title="希腊字母">
        <Row k="Delta 即期" hint="对冲用即期" v={fmtPct(g?.deltaSpot ?? NaN, 2)} tone={dConv === "spot" ? "gold" : undefined} />
        <Row k="Delta 远期" hint="对冲用远期" v={fmtPct(g?.deltaFwd ?? NaN, 2)} tone={dConv === "forward" ? "gold" : undefined} />
        <Row k="Delta PA 即期" hint={`权利金付 ${conv.base}`} v={fmtPct(g?.deltaPA ?? NaN, 2)} tone={dConv === "pa-spot" ? "gold" : undefined} />
        <Row k="Delta PA 远期" v={fmtPct(g?.deltaPAFwd ?? NaN, 2)} tone={dConv === "pa-forward" ? "gold" : undefined} />
        <Row k="Gamma" hint={`S 动 1%,delta 变 ${fmtPct(g ? g.gamma * S * 0.01 : NaN, 2)}`} v={n(g?.gamma, 4)} />
        <Row k="Vega" hint="每 1% 波动率" v={n(g?.vegaPct, 6)} />
        <Row k="Theta" hint="每日历日" v={n(g?.thetaDay, 6)} tone={g && g.thetaDay < 0 ? "neg" : undefined} />
        <Row k="Vanna" hint="σ 动 1%,delta 变" v={fmtPct(ok ? vanna(inp) * 0.01 : NaN, 3)} />
        <Row k="Volga" hint="σ 动 1%,vega 变" v={n(ok ? volga(inp) * 1e-4 : NaN, 6)} />
        <Row k="Rho" hint={`${conv.quote} / ${conv.base} 利率动 1%`} v={`${n(g && g.rhoD * 0.01, 5)} / ${n(g && g.rhoF * 0.01, 5)}`} />
        <Note>金色是 {mkt.pair} 的常用口径:{dConv === conv.delta ? conv.deltaConvNote : `1 年以上改用${CONV_LABEL[dConv]}`}。</Note>
      </Card>

      <Card title="隐含波动率反推">
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1"><Field label={`市场期权价(${conv.quote} / 1 ${conv.base})`} value={ivPrice} onChange={setIvPrice} step="0.0001" min={0} /></div>
          <Btn onClick={() => g && setIvPrice(+g.price.toFixed(8))} disabled={!g}>填入理论价</Btn>
        </div>
        <div className="mt-3">
          <Row k="隐含 σ" v={!ivAsked ? "—" : Number.isFinite(iv) ? fmtPct(iv, 3) : "无解:低于内在值或超过上界"} tone={ivAsked && !Number.isFinite(iv) ? "neg" : "gold"} />
        </div>
        <div className="mt-2 flex justify-end">
          <FlashBtn action={() => setMkt({ sigma: +iv.toFixed(8) })} disabled={!(iv > 0)} done="✓ 已写回">写回全局 σ</FlashBtn>
        </div>
        <Note>只用 S、利率、期限和左侧的 K,与全局 σ 无关;两者之差就是微笑。</Note>
      </Card>

      <Card title="随即期变化" className="md:col-span-2" actions={<Seg label="曲线指标" value={metric} onChange={setMetric} options={METRICS} />}>
        {ok ? (
          <LineChart
            label={`${METRICS.find((m) => m.value === metric)!.label}随即期变化的曲线`}
            series={[{ pts, color: "gold" }]}
            marks={[{ x: K, label: `K ${fmt(K, prec)}`, color: "steel" }, { x: S, label: `S ${fmt(S, prec)}`, color: "crimson" }]}
            dots={[{ x: S, y: yNow, label: fmt(yNow, yd + 2), color: "gold" }]}
            xFmt={(x) => fmt(x, Math.min(prec, 3))} yFmt={(y) => fmt(y, yd)}
          />
        ) : <p className="py-10 text-center text-xs text-slate2">输入修正后显示。</p>}
      </Card>
    </div>
  );
}
