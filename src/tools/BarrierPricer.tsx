/** 障碍期权:8 种组合、返还金、连续或离散监控。价格按 vanna-volga 计入微笑,希腊字母和曲线按 ATM 波动率 */
import { useEffect, useMemo, useState } from "react";
import { useMarket, usePairParam } from "../state/useMarket";
import { isRecord, load, num, oneOf, save } from "../state/store";
import { pairConv } from "../lib/conventions";
import { marketErrors } from "../lib/marketState";
import { barrierGreeks, barrierPrice, bgkAdjustedBarrier, discretePrice, type InOut, type UpDown } from "../lib/barrier";
import { gkPrice, type CP } from "../lib/gk";
import { pairSmile } from "../lib/surface";
import { vannaVolga } from "../lib/vannavolga";
import { fmt, fmtPct, fmtSigned } from "../lib/format";
import { Card, Errors, Field, Note, Row, Seg, SmileNote, Table, VvNote } from "../components/ui";
import { Legend, LineChart } from "../components/chart";

type Mon = "continuous" | "discrete";
const KEY = "fx-barrier-v3";
interface Saved { pair: string; cp: CP; ud: UpDown; io: InOut; mon: Mon; mObs: number; K: number | null; B: number | null; rebate: number }
const EMPTY: Saved = { pair: "", cp: "call", ud: "down", io: "out", mon: "continuous", mObs: 63, K: null, B: null, rebate: 0 };
const parse = (r: unknown): Saved | null => isRecord(r) ? {
  pair: typeof r.pair === "string" ? r.pair : "", cp: oneOf(r.cp, ["call", "put"]) ?? "call", ud: oneOf(r.ud, ["down", "up"]) ?? "down",
  io: oneOf(r.io, ["out", "in"]) ?? "out", mon: oneOf(r.mon, ["continuous", "discrete"]) ?? "continuous",
  mObs: num(r.mObs) ?? 63, K: num(r.K), B: num(r.B), rebate: num(r.rebate) ?? 0,
} : null;

export default function BarrierPricer() {
  const { mkt } = useMarket();
  const { S, rd, rf, sigma, T, rr25, bf25, notional } = mkt;
  const conv = pairConv(mkt.pair), prec = conv.spotPrecision, step = String(10 ** -prec);

  const [init] = useState(() => load(KEY, parse, EMPTY));
  const kept = (m: { pair: string }, v: number | null) => (init.pair === m.pair ? v : null); // 存档的 K、B 只属于当时的货币对
  const [cp, setCp] = useState<CP>(init.cp), [ud, setUd] = useState<UpDown>(init.ud), [io, setIo] = useState<InOut>(init.io);
  const [K, setK] = usePairParam("barrier.K", (m) => kept(m, init.K) ?? +m.S.toFixed(pairConv(m.pair).spotPrecision));
  const [B, setB] = usePairParam("barrier.B", (m) => kept(m, init.B) ?? +(m.S * (ud === "up" ? 1.03 : 0.97)).toFixed(pairConv(m.pair).spotPrecision));
  const [rebate, setRebate] = usePairParam("barrier.rebate", (m) => kept(m, init.rebate) ?? 0);
  const [mon, setMon] = useState<Mon>(init.mon), [mObs, setMObs] = useState(init.mObs);
  useEffect(() => save(KEY, { pair: mkt.pair, cp, ud, io, K, B, rebate, mon, mObs }), [mkt.pair, cp, ud, io, K, B, rebate, mon, mObs]);

  // 换方向、换货币对之后障碍落在另一侧,就镜像过去,否则一点“向上”就报错
  const mirror = (v: UpDown) => { if (S > 0 && B > 0 && (v === "down" ? B >= S : B <= S)) setB(+((S * S) / B).toFixed(prec)); };
  const flip = (v: UpDown) => { setUd(v); mirror(v); };
  const [seen, setSeen] = useState(mkt.pair);
  if (seen !== mkt.pair) { setSeen(mkt.pair); mirror(ud); }

  const m = Math.max(1, Math.round(mObs)), obs = mon === "discrete" ? m : undefined;
  const errs = marketErrors(mkt);
  if (!(K > 0)) errs.push("行权价 K 要填正数");
  if (!(B > 0)) errs.push("障碍 B 要填正数");
  if (!(rebate >= 0)) errs.push("返还金要填 0 或正数");
  if (mon === "discrete" && !(mObs >= 1)) errs.push("观察次数至少 1 次");
  if (S > 0 && B > 0 && (ud === "down" ? B >= S : B <= S)) errs.push(`${ud === "down" ? "向下障碍要低于" : "向上障碍要高于"}即期,否则合约起始就已触碰`);
  const ok = errs.length === 0;

  const smile = useMemo(() => pairSmile(mkt.pair, { S, rd, rf, T, sigma, rr25, bf25 }), [mkt.pair, S, rd, rf, T, sigma, rr25, bf25]);
  const r = useMemo(() => {
    if (!ok) return null;
    const c = { S, K, B, rd, rf, sigma, T, rebate }, vv = smile && vannaVolga({ S, rd, rf, sigma, T, smile });
    const g = barrierGreeks(cp, ud, io, c, obs), bare = (x: InOut) => vv?.barrier(cp, ud, x, { K, B }, obs).price ?? barrierPrice(cp, ud, x, { ...c, rebate: 0 }, obs);
    return {
      g, vv, ...(vv?.barrier(cp, ud, io, { K, B, rebate }, obs) ?? { flat: g.price, price: g.price, weight: NaN, capped: false }),
      vanilla: gkPrice(cp, { ...c, sigma: smile ? smile.vol(K) : sigma }), ki: bare("in"), ko: bare("out"),
      hedge: vv?.barrierHedge(cp, ud, io, { K, B, rebate }, obs) ?? [], adj: obs ? bgkAdjustedBarrier(B, S, sigma, T, obs) : B,
    };
  }, [ok, smile, S, K, B, rd, rf, sigma, T, rebate, cp, ud, io, obs]);

  const tight = ok && obs !== undefined && obs > 1 && Math.abs(Math.log(B / S)) < sigma * Math.sqrt(T / obs); // 只看一次有闭式解,不用提示
  const name = `${ud === "down" ? "Down" : "Up"}-and-${io === "out" ? "Out" : "In"} ${cp === "call" ? "Call" : "Put"}`;

  const curves = useMemo(() => {
    if (!r) return null;
    const w = Math.min(0.5, Math.max(4 * sigma * Math.sqrt(T), 1.3 * Math.abs(B / S - 1), 1.3 * Math.abs(K / S - 1)));
    const xs = Array.from({ length: 161 }, (_, i) => S * (1 - w + (2 * w * i) / 160));
    const c = { S, K, B, rd, rf, sigma, T, rebate };
    return {
      bar: xs.map((x): [number, number] => [x, obs ? discretePrice(cp, ud, io, { ...c, S: x }, obs) : barrierPrice(cp, ud, io, { ...c, S: x })]), // 离散监控时越过障碍、还没到观察日的那一段也有价
      van: xs.map((x): [number, number] => [x, gkPrice(cp, { ...c, S: x })]),
    };
  }, [r, S, K, B, rd, rf, sigma, T, rebate, cp, ud, io, obs]);

  const px = (x: number | undefined, d = 6) => fmt(x ?? NaN, d);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="合约">
        <div className="grid gap-2 sm:grid-cols-3">
          <Seg label="期权方向" value={cp} onChange={setCp} options={[{ value: "call", label: "Call" }, { value: "put", label: "Put" }]} />
          <Seg label="障碍方向" value={ud} onChange={flip} options={[{ value: "down", label: "向下" }, { value: "up", label: "向上" }]} />
          <Seg label="敲入或敲出" value={io} onChange={setIo} options={[{ value: "out", label: "敲出" }, { value: "in", label: "敲入" }]} />
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <Field label="行权价 K" value={K} onChange={setK} step={step} min={0} />
          <Field label="障碍 B" value={B} onChange={setB} step={step} min={0} />
          <Field label={`返还金(${conv.quote} / 1 ${conv.base})`} value={rebate} onChange={setRebate} step="0.001" min={0} />
          {mon === "discrete" && <Field label="观察次数(3 个月每日 ≈ 63)" value={mObs} onChange={setMObs} step="1" min={1} suffix="次" />}
        </div>
        <Seg label="监控方式" value={mon} onChange={setMon} className="mt-3" options={[{ value: "continuous", label: "连续监控" }, { value: "discrete", label: "离散监控" }]} />
        <Errors items={errs} />
        <Note>{io === "out" ? "返还金在敲出当时付。" : "返还金在到期仍未敲入时付。"}</Note>
      </Card>

      <Card title={name}>
        <Row k="期权价" hint={`${conv.quote} / 1 ${conv.base}`} v={px(r?.price)} tone="gold" />
        <Row k={`总价 ${conv.quote}`} hint={`名义 ${fmt(notional, 0)} ${conv.base}`} v={px(r ? r.price * notional : NaN, 2)} tone="gold" />
        <Row k="理论价 TV" hint="只用 ATM 波动率" v={px(r?.flat)} />
        <Row k="占香草" hint={`香草 ${px(r?.vanilla)}`} v={fmtPct(r ? r.price / r.vanilla : NaN, 2)} />
        <Row k="Delta 即期" v={fmtPct(r?.g.delta ?? NaN, 2)} />
        <Row k="Gamma" hint={`S 动 1%,delta 变 ${fmtPct(r ? r.g.gamma * S * 0.01 : NaN, 2)}`} v={px(r?.g.gamma, 4)} />
        <Row k="Vega" hint="每 1% 波动率" v={px(r?.g.vegaPct)} />
        {mon === "discrete" && m > 1 && <Row k="修正后障碍" hint={`平移 ${fmtSigned(r ? (r.adj - B) * conv.pipFactor : NaN, 1)} pips`} v={px(r?.adj, prec + 1)} />}
        <Row k="敲入 + 敲出" hint="应等于香草" v={`${px(r?.ki)} + ${px(r?.ko)}`} tone={r && Math.abs(r.ki + r.ko - r.vanilla) < 1e-9 * S ? "pos" : r ? "neg" : undefined} />
        <Note>价格用 vanna-volga 计入微笑,是近似价;希腊字母按 ATM 波动率算。</Note>
        <VvNote vv={r?.vv} capped={r?.capped} />
        {ok && <SmileNote smile={smile} />}
        {tight && <p role="status" className="mt-3 text-xs text-crimson">障碍离现价不到一个观察间隔的波动,离散监控的修正在这里误差大,只作参考。</p>}
      </Card>

      <Card title="价格随即期变化" className="lg:col-span-2">
        {curves && (
          <>
            <Legend items={[{ color: "gold", label: `${name}(TV)` }, { color: "steel", label: "同条款香草(TV)", dash: true }]} />
            <LineChart label={`${name} 与同条款香草的价格随即期变化`} includeZero
              series={[{ pts: curves.bar, color: "gold", label: "障碍" }, { pts: curves.van, color: "steel", dash: true, label: "香草" }]}
              marks={[{ x: S, label: `S ${fmt(S, prec)}`, color: "cloud" }, { x: K, label: `K ${fmt(K, prec)}`, color: "steel" }, { x: B, label: `B ${fmt(B, prec)}`, color: "crimson" }]}
              dots={smile && r ? [{ x: S, y: r.price, color: "crimson", label: `计入微笑 ${fmt(r.price, S > 20 ? 2 : 4)}` }] : []}
              xFmt={(x) => fmt(x, Math.min(prec, 3))} yFmt={(y) => fmt(y, S > 20 ? 2 : 4)} />
          </>
        )}
      </Card>

      {r && r.hedge.length > 0 && (
        <Card title="用三只香草复制波动率风险" className="lg:col-span-2">
          <Table label="复制组合" className="min-w-0" head={["香草", "行权价", "市场 σ", `名义 ${conv.base}`]} rows={r.hedge.map((l) => ({ key: l.label, cells: [
            `${l.qty < 0 ? "卖" : "买"} ${l.label}`, fmt(l.K, prec), fmtPct(l.sigma, 2), fmt(Math.abs(l.qty) * notional, 0)] }))} />
          <Note>照表买卖,得到的 vega、vanna、volga 与持有这张合约相同;要对冲就反着做。</Note>
        </Card>
      )}
    </div>
  );
}
