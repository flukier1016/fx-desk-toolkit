/** Delta ⇄ 行权价换算:四种 delta 约定并排给出,同一个 25Δ 对应四个不同的行权价 */
import { useMemo } from "react";
import { gk, strikeFromDelta, atmStrike, deltaIn, dnsKind, fwd, type CP } from "../lib/gk";
import { useKept, useMarket, usePairParam } from "../state/useMarket";
import { pairConv, defaultDelta, CONV_LABEL, CONVS } from "../lib/conventions";
import { marketErrors, PRICING } from "../lib/marketState";
import { fmt, fmtPct } from "../lib/format";
import { Card, Errors, Field, Row, Note, Seg, Btn } from "../components/ui";

const QUICK = [0.1, 0.15, 0.25, 0.35];

export default function DeltaStrike() {
  const { mkt } = useMarket();
  const { S, rd, rf, sigma, T } = mkt;
  const pc = pairConv(mkt.pair), prec = pc.spotPrecision, own = defaultDelta(pc, T), atm = pc.atm === "atmf" ? "atmf" : dnsKind(own);

  const [cp, setCp] = useKept<CP>("delta.cp", "call");
  const [deltaPct, setDeltaPct] = useKept("delta.pct", 25);
  const [K, setK] = usePairParam("delta.K", (m) => +(m.S * 1.0125).toFixed(pairConv(m.pair).spotPrecision));

  const errs = marketErrors(mkt, PRICING), deltaOk = deltaPct > 0 && deltaPct < 100;
  const F = fwd(S, rd, rf, T);
  const strikes = useMemo(
    () => CONVS.map((conv) => ({ conv, K: strikeFromDelta(cp, deltaPct / 100, S, rd, rf, sigma, T, conv) })),
    [cp, deltaPct, S, rd, rf, sigma, T],
  );
  const ref = strikes.find((x) => x.conv === own)!.K;
  const g = useMemo(() => gk(cp, { S, K, rd, rf, sigma, T }), [cp, S, K, rd, rf, sigma, T]);
  const pips = (x: number) => fmt(x * pc.pipFactor, 0);

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="市场" className="md:col-span-2">
        <div className="grid items-center gap-x-8 md:grid-cols-[minmax(16rem,1fr)_2fr]">
          <Seg label="期权方向" value={cp} onChange={setCp}
            options={[{ value: "call", label: `Call 买 ${pc.base}` }, { value: "put", label: `Put 卖 ${pc.base}` }]} />
          <Row k="远期 F" hint={`掉期点 ${fmt((F - S) * pc.pipFactor, 1)}`} v={fmt(F, prec)} />
        </div>
        <Errors items={errs} />
        <Note>这页只用顶部的 ATM σ,没有计入微笑;微笑上的 10Δ、25Δ 行权价在微笑页。</Note>
      </Card>

      <Card title="Delta → 行权价">
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1"><Field label="Delta(绝对值)" value={deltaPct} onChange={setDeltaPct} step="1" min={1} suffix="%" /></div>
          {QUICK.map((d) => <Btn key={d} onClick={() => setDeltaPct(d * 100)}>{d * 100}Δ</Btn>)}
        </div>
        <div className="mt-3">
          {strikes.map(({ conv, K: k }) => (
            <Row key={conv} k={CONV_LABEL[conv]} tone={conv === own ? "gold" : undefined}
              hint={conv === own ? `${mkt.pair} 常用` : Number.isFinite(k) && Number.isFinite(ref) ? `差 ${pips(k - ref)} pips` : undefined}
              v={Number.isFinite(k) ? <button type="button" className="underline decoration-dotted underline-offset-4" title="填到右侧反算" onClick={() => setK(+k.toFixed(prec))}>{fmt(k, prec)}</button> : deltaOk && errs.length === 0 ? "够不到" : "—"} />
          ))}
        </div>
        <Errors items={deltaOk ? [] : ["Delta 要在 0 到 100% 之间"]} />
        <Note>报价单上的 25Δ 是曲面坐标,不是固定行权价,询价前先对齐约定;PA call 对同一 delta 有两个解,这里取市场惯用的高行权价。</Note>
      </Card>

      <Card title="行权价 → Delta">
        <Field label="行权价 K" value={K} onChange={setK} step={String(10 ** -prec)} min={0} />
        <div className="mt-3">
          {CONVS.map((conv) => <Row key={conv} k={CONV_LABEL[conv]} v={fmtPct(deltaIn(conv, g), 2)} tone={conv === own ? "gold" : undefined} />)}
          <Row k="期权价" hint={`${pc.quote} / 1 ${pc.base}`} v={fmt(g.price, 6)} />
          <Row k="K / F" v={fmt(K / F, 4)} />
        </div>
        <Errors items={K > 0 ? [] : ["行权价 K 要填正数"]} />
      </Card>

      <Card title="ATM 行权价" className="md:col-span-2">
        <div className="grid gap-x-8 md:grid-cols-3">
          <Row k="远期平值 ATMF" hint="K = F" v={fmt(atmStrike("atmf", S, rd, rf, sigma, T), prec)} tone={atm === "atmf" ? "gold" : undefined} />
          <Row k="零 delta 跨式" hint="F·e^(+σ²T/2)" v={fmt(atmStrike("dns", S, rd, rf, sigma, T), prec)} tone={atm === "dns" ? "gold" : undefined} />
          <Row k="零 delta 跨式 PA" hint="F·e^(−σ²T/2)" v={fmt(atmStrike("dns-pa", S, rd, rf, sigma, T), prec)} tone={atm === "dns-pa" ? "gold" : undefined} />
        </div>
      </Card>
    </div>
  );
}
