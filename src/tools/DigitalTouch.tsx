/** 数字与触碰期权:到期数字、单边触碰/不触碰、双边不触碰;赔付货币和支付时点都可选。
 *  价格都计入微笑:数字用微笑的斜率,触碰类用 vanna-volga;同时给出只用 ATM 波动率的理论价 TV */
import { useMemo } from "react";
import { useKept, useMarket, usePairParam } from "../state/useMarket";
import { pairConv } from "../lib/conventions";
import { marketErrors } from "../lib/marketState";
import { assetDigital, cashDigital, doubleNoTouch, noTouch, oneTouch, smileDigital, type PayCcy, type PayTiming } from "../lib/digital";
import { vannaVolga, type VvPrice } from "../lib/vannavolga";
import { pairSmile } from "../lib/surface";
import type { CP } from "../lib/gk";
import { fmt, fmtPct, fmtSigned } from "../lib/format";
import { Card, Errors, Field, Note, Row, Seg, SmileNote, VvNote } from "../components/ui";
import { Legend, LineChart } from "../components/chart";

const at = (k: number) => (m: { pair: string; S: number }) => +(m.S * k).toFixed(pairConv(m.pair).spotPrecision);

export default function DigitalTouch() {
  const { mkt } = useMarket();
  const { S, rd, rf, sigma, T, rr25, bf25, notional } = mkt;
  const c = pairConv(mkt.pair), prec = c.spotPrecision, step = String(10 ** -prec);

  const [ccy, setCcy] = useKept<PayCcy>("digital.ccy", "dom");
  const [cp, setCp] = useKept<CP>("digital.cp", "call");
  const [timing, setTiming] = useKept<PayTiming>("digital.timing", "expiry");
  const [chart, setChart] = useKept<"ot" | "dnt">("digital.chart", "ot");
  const [K, setK] = usePairParam("digital.K", at(1.007));
  const [H, setH] = usePairParam("digital.H", at(0.985));
  const [L, setL] = usePairParam("digital.L", at(0.98));
  const [U, setU] = usePairParam("digital.U", at(1.02));

  const errs = marketErrors(mkt);
  if (!(K > 0)) errs.push("行权价 K 要填正数");
  if (!(H > 0)) errs.push("触碰价 H 要填正数");
  if (!(L > 0 && U > L)) errs.push("双边区间要满足 0 < 下界 < 上界");
  const ok = errs.length === 0;

  const pay = ccy === "dom" ? c.quote : c.base;
  // 引擎返回本币现值;报价惯例是“占赔付金额的百分比”,付外币时要除以即期
  const unit = ccy === "dom" ? 1 : S;
  const price = (v: number) => fmtPct(v / unit, 2);
  const worth = (v: number) => `${fmt(v * notional, 0)} ${c.quote}`;

  const smile = useMemo(() => pairSmile(mkt.pair, { S, rd, rf, T, sigma, rr25, bf25 }), [mkt.pair, S, rd, rf, T, sigma, rr25, bf25]);
  const vv = useMemo(() => (ok && smile ? vannaVolga({ S, rd, rf, T, sigma, smile }) : null), [ok, S, rd, rf, T, sigma, smile]);
  const tv = (flat: number): Pick<VvPrice, "flat" | "price" | "capped"> => ({ flat, price: flat, capped: false }); // 没有微笑时只剩理论价
  const dig = { S, K, rd, rf, sigma, T };
  const digTv = ccy === "dom" ? cashDigital(cp, dig) : assetDigital(cp, dig);
  const d = smile ? smileDigital(cp, dig, smile.vol, ccy) : digTv;
  const probITM = (smile ? smileDigital(cp, dig, smile.vol) : cashDigital(cp, dig)) * Math.exp(rd * T);

  const touch = (t: PayTiming) => vv?.oneTouch(H, t, ccy) ?? tv(oneTouch(S, H, rd, rf, sigma, T, t, ccy));
  const ot = touch(timing), nt = vv?.noTouch(H, ccy) ?? tv(noTouch(S, H, rd, rf, sigma, T, ccy));
  const range = (pay: PayCcy) => vv?.doubleNoTouch(L, U, pay) ?? tv(doubleNoTouch(S, L, U, rd, rf, sigma, T, pay));
  const dnt = range(ccy), grow = Math.exp(rd * T); // 付本币的到期价除以贴现因子就是风险中性概率
  const pHit = 1 - (vv?.noTouch(H).price ?? noTouch(S, H, rd, rf, sigma, T)) * grow, pStay = range("dom").price * grow;
  const outside = S <= L || S >= U;

  const reach = Math.min(0.5, 3.2 * sigma * Math.sqrt(T));
  const curves = useMemo(() => {
    if (!ok) return null;
    const pts = Array.from({ length: 101 }, (_, i): [number, number, number] => {
      if (chart === "ot") {
        const h = S * (1 - reach + (2 * reach * i) / 100), x = vv?.oneTouch(h, timing, ccy), flat = x?.flat ?? oneTouch(S, h, rd, rf, sigma, T, timing, ccy);
        return [h, (x?.price ?? flat) / unit, flat / unit];
      }
      const w = (reach * (i + 1)) / 101, x = vv?.doubleNoTouch(S * (1 - w), S * (1 + w), ccy), flat = x?.flat ?? doubleNoTouch(S, S * (1 - w), S * (1 + w), rd, rf, sigma, T, ccy);
      return [w, (x?.price ?? flat) / unit, flat / unit];
    });
    return { price: pts.map(([x, p]): [number, number] => [x, p]), flat: pts.map(([x, , f]): [number, number] => [x, f]) };
  }, [ok, vv, chart, S, rd, rf, sigma, T, timing, ccy, reach, unit]);
  const lines = curves && { series: [{ pts: curves.price, color: "gold" as const, label: vv ? "计入微笑" : "" }, ...(vv ? [{ pts: curves.flat, color: "steel" as const, dash: true, label: "TV" }] : [])] };
  const tvRow = (flat: number) => <Row k="理论价 TV" hint="只用 ATM 波动率" v={price(flat)} />;

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <Seg label="赔付货币" value={ccy} onChange={setCcy} options={[{ value: "dom", label: `付 ${c.quote}` }, { value: "for", label: `付 ${c.base}` }]} className="min-w-52" />
          <p className="text-xs text-slate2">价格按赔付金额的百分比报,已计入微笑页的 RR/BF;现值按赔付 {fmt(notional, 0)} {pay} 折成 {c.quote}。</p>
        </div>
        <Errors items={errs} />
        {ok && <SmileNote smile={smile} />}
        <VvNote vv={vv} of="触碰的" />
      </Card>

      <Card title="到期数字">
        <Seg label="方向" value={cp} onChange={setCp} className="mb-3" options={[{ value: "call", label: "到期高于 K" }, { value: "put", label: "到期低于 K" }]} />
        <Field label="行权价 K" value={K} onChange={setK} step={step} min={0} />
        <div className="mt-3">
          <Row k="价格" v={price(d)} tone="gold" />
          <Row k="现值" v={worth(d)} />
          {tvRow(digTv)}
          <Row k="风险中性概率" v={fmtPct(probITM, 2)} />
        </div>
        <Note>只看到期那一刻;价格等于无限窄的看涨或看跌价差,两条腿各用自己的波动率。</Note>
      </Card>

      <Card title="单边触碰">
        <Seg label="支付时点" value={timing} onChange={setTiming} className="mb-3" options={[{ value: "expiry", label: "到期付" }, { value: "hit", label: "触碰即付" }]} />
        <Field label={`触碰价 H(${H < S ? "向下触碰" : H > S ? "向上触碰" : "已在触碰价"})`} value={H} onChange={setH} step={step} min={0} />
        <div className="mt-3">
          <Row k="触碰 One-touch" v={price(ot.price)} tone="gold" />
          <Row k="现值" v={worth(ot.price)} />
          {tvRow(ot.flat)}
          <Row k="不触碰 No-touch" hint="到期付" v={price(nt.price)} />
          <Row k="触碰概率" v={fmtPct(pHit, 2)} />
          {timing === "hit" && <Row k="比到期付多" v={fmtSigned(((ot.price - touch("expiry").price) / unit) * 1e4, 1) + " bp"} />}
        </div>
        <VvNote capped={ot.capped} />
        <Note>[0, T] 内连续监控;支付时点先和对手确认,利率越高差别越大。</Note>
      </Card>

      <Card title="双边不触碰">
        <div className="grid grid-cols-2 gap-3">
          <Field label="下界 L" value={L} onChange={setL} step={step} min={0} />
          <Field label="上界 U" value={U} onChange={setU} step={step} min={0} />
        </div>
        <div className="mt-3">
          <Row k="价格" v={price(dnt.price)} tone="gold" />
          <Row k="现值" v={worth(dnt.price)} />
          {tvRow(dnt.flat)}
          <Row k="全程留在区间内" hint="概率" v={fmtPct(pStay, 2)} />
          <Row k="赔率" hint="赔付 ÷ 权利金" v={dnt.price > 1e-6 * unit ? `${fmt(unit / dnt.price, 2)} 倍` : "—"} />
        </div>
        <VvNote capped={dnt.capped} />
        <Note>{outside ? "即期已在区间外,合约起始就作废。" : "区间内收租、出界归零,相当于卖波动率。"}</Note>
      </Card>

      <Card title={chart === "ot" ? "触碰价格随触碰价变化" : "双边不触碰随区间宽度变化"} className="lg:col-span-3"
        actions={<Seg label="图表" value={chart} onChange={setChart} options={[{ value: "ot", label: "单边触碰" }, { value: "dnt", label: "双边不触碰" }]} />}>
        {lines && vv && <Legend items={[{ color: "gold", label: "计入微笑(vanna-volga 近似)" }, { color: "steel", label: "理论价 TV", dash: true }]} />}
        {lines && (chart === "ot" ? (
          <LineChart label="单边触碰价格随触碰价变化" {...lines} includeZero height={240}
            marks={[{ x: S, label: `S ${fmt(S, prec)}`, color: "steel" }, { x: H, label: `H ${fmt(H, prec)}`, color: "crimson" }]}
            dots={Math.abs(H / S - 1) <= reach ? [{ x: H, y: ot.price / unit, color: "gold", label: price(ot.price) }] : []}
            xFmt={(x) => fmt(x, Math.min(prec, 3))} yFmt={(y) => fmtPct(y, 0)} />
        ) : (
          <LineChart label="双边不触碰价格随对称区间半宽变化" {...lines} includeZero height={240}
            xFmt={(x) => `±${fmt(x * 100, 1)}%`} yFmt={(y) => fmtPct(y, 0)} xTitle="以即期为中心的区间半宽" />
        ))}
      </Card>
    </div>
  );
}
