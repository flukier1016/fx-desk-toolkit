/** 客户结构:区间远期、参与远期、海鸥、敲出远期。给定保护价或障碍,反解让期初权利金为零的另一头 */
import { useEffect, useMemo, useState } from "react";
import { buildStructure, STRUCT_ERRORS, type Dir, type StructId } from "../lib/structures";
import { pairSmile } from "../lib/surface";
import { vannaVolga } from "../lib/vannavolga";
import { fwd } from "../lib/gk";
import { useMarket } from "../state/useMarket";
import { isRecord, load, num, oneOf, save } from "../state/store";
import { pairConv } from "../lib/conventions";
import { marketErrors, PRICING } from "../lib/marketState";
import { fmt, fmtPct } from "../lib/format";
import { Btn, Card, Errors, Field, Note, Row, Seg, Select, SmileNote, Table, VvNote } from "../components/ui";
import { Legend, LineChart } from "../components/chart";

const KINDS: { value: StructId; label: string; about: string }[] = [
  { value: "range", label: "区间远期", about: "越过保护价就锁在保护价,越过融资腿就锁在融资腿,中间随市。" },
  { value: "participating", label: "参与远期", about: "最差锁在保护价;行情有利时,按参与率分享好处。" },
  { value: "seagull", label: "海鸥", about: "保护只到封顶价为止,换来更好的融资腿;越过封顶价后重新暴露。" },
  { value: "ko-forward", label: "敲出远期", about: "价格比普通远期好,但途中碰到障碍就作废,最需要保护时反而没有。" },
];

/** 改过的价位按“货币对|方向”分开记;没改过的跟着行情走 */
type Levels = { K?: number; cap?: number; B?: number };
interface Saved { id: StructId; dir: Dir; levels: Record<string, Levels> }
const KEY = "fx-structures-v1";
const parse = (r: unknown): Saved | null => isRecord(r) ? {
  id: oneOf(r.id, KINDS.map((k) => k.value)) ?? "range", dir: oneOf(r.dir, ["buy", "sell"]) ?? "buy",
  levels: isRecord(r.levels) ? Object.fromEntries(Object.entries(r.levels).flatMap(([k, v]) => (isRecord(v) ? [[k, { K: num(v.K) ?? undefined, cap: num(v.cap) ?? undefined, B: num(v.B) ?? undefined }]] : []))) : {},
} : null;

export default function Structures() {
  const { mkt } = useMarket();
  const { S, rd, rf, T, sigma, rr25, bf25, notional } = mkt;
  const c = pairConv(mkt.pair), prec = c.spotPrecision, step = String(10 ** -prec);

  const [{ id, dir, levels }, setSt] = useState<Saved>(() => load(KEY, parse, { id: "range", dir: "buy", levels: {} }));
  useEffect(() => save(KEY, { id, dir, levels }), [id, dir, levels]);
  const setId = (v: StructId) => setSt((x) => ({ ...x, id: v })), setDir = (v: Dir) => setSt((x) => ({ ...x, dir: v }));
  const F = fwd(S, rd, rf, T), at = (k: number, x = F) => +(x * Math.exp((dir === "buy" ? 1 : -1) * k * sigma * Math.sqrt(T))).toFixed(prec);
  const beyond = dir === "buy" ? Math.max : Math.min; // 障碍还要在现价外侧:利差大时,远期外两个标准差可能仍在现价里侧
  const slot = `${mkt.pair}|${dir}`, own = levels[slot] ?? {}, { K = at(0.4), cap = at(1.5), B = beyond(at(2), at(1, S)) } = own;
  const set = (patch: Levels) => setSt((x) => ({ ...x, levels: { ...x.levels, [slot]: { ...x.levels[slot], ...patch } } }));

  const smile = useMemo(() => pairSmile(mkt.pair, { S, rd, rf, T, sigma, rr25, bf25 }), [mkt.pair, S, rd, rf, T, sigma, rr25, bf25]);
  const errs = marketErrors(mkt, [...PRICING, "notional", "rr25", "bf25"]);
  if (errs.length === 0 && !smile) errs.push("微笑页的 RR/BF 推不出正常的微笑,先去那边修正");
  const vv = errs.length || !smile ? null : vannaVolga({ S, rd, rf, T, sigma, smile });
  const Kx = fmt(K, prec) === fmt(F, prec) ? F : K; // 照抄页面上的远期作保护价,差的只是四舍五入,就按远期本身算
  const st = vv && smile && buildStructure(id, dir, { S, rd, rf, T, sigma, vol: smile.vol, vv }, Kx, id === "ko-forward" ? B : cap);
  if (typeof st === "string") errs.push(STRUCT_ERRORS[st]);
  const r = st && typeof st === "object" ? st : null;

  const buy = dir === "buy", fin = buy ? "看跌" : "看涨", pips = (x: number) => `${x < 0 ? "差" : "好"} ${fmt(Math.abs(x) * c.pipFactor, 0)} pips`;
  const better = (x: number) => (buy ? F - x : x - F); // 正数 = 比普通远期好
  const kind = KINDS.find((k) => k.value === id)!;
  const chart = !r ? null : (() => {
    const w = Math.max(3 * sigma * Math.sqrt(T), ...r.legs.map((l) => 1.3 * Math.abs(Math.log(l.K / F))), id === "ko-forward" ? 1.4 * Math.abs(Math.log(B / F)) : 0);
    const xs = Array.from({ length: 121 }, (_, i) => F * Math.exp(-w + (2 * w * i) / 120));
    const dead = (x: number) => id === "ko-forward" && (buy ? x >= B : x <= B);
    return { rate: xs.map((x): [number, number] => [x, dead(x) ? x : r.rate(x)]), spot: xs.map((x): [number, number] => [x, x]), F: [[xs[0], F], [xs[120], F]] as [number, number][] };
  })();

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="结构" className="md:col-span-2" actions={<Btn disabled={!levels[slot]} onClick={() => setSt((x) => { const { [slot]: _, ...rest } = x.levels; return { ...x, levels: rest }; })}>恢复默认价位</Btn>}>
        <Seg label="客户方向" value={dir} onChange={setDir} className="mb-3 md:max-w-md" options={[{ value: "buy", label: `客户要买 ${c.base}(进口商)` }, { value: "sell", label: `客户要卖 ${c.base}(出口商)` }]} />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Select label="结构" value={id} onChange={setId} options={KINDS} />
          {id === "ko-forward" ? <Field label={`敲出障碍(${buy ? "上方" : "下方"})`} value={B} onChange={(v) => set({ B: v })} step={step} min={0} /> : <Field label={`保护价(最${buy ? "高买" : "低卖"}价)`} value={K} onChange={(v) => set({ K: v })} step={step} min={0} />}
          {id === "seagull" && <Field label="封顶价(保护到此为止)" value={cap} onChange={(v) => set({ cap: v })} step={step} min={0} />}
        </div>
        <Errors items={errs} />
        <Note>{kind.about}</Note>
      </Card>

      <Card title="零成本解">
        <Row k={id === "participating" ? "参与率" : id === "ko-forward" ? "执行汇率" : `卖出${fin}的行权价`} v={r ? (id === "participating" ? fmtPct(r.solved, 1) : fmt(r.solved, prec)) : "—"} tone="gold" />
        <Row k="普通远期" v={fmt(F, prec)} />
        {id === "ko-forward"
          ? <><Row k="未敲出时比远期" v={r ? pips(better(r.solved)) : "—"} tone="pos" /><Row k="敲出后" v="按市价换汇" tone="neg" /><Row k="只用 ATM 波动率的执行汇率" v={fmt(r?.flat ?? NaN, prec)} /></>
          : <><Row k={id === "seagull" ? "封顶价以内最差" : "最差汇率"} hint={r ? `比远期${pips(better(Kx))}` : undefined} v={r ? fmt(Kx, prec) : "—"} />
            <Row k="最好汇率" hint={id !== "participating" && r ? `比远期${pips(better(r.solved))}` : undefined} v={r ? (id === "participating" ? "随行情,不封顶" : fmt(r.solved, prec)) : "—"} tone="pos" /></>}
        <Row k="期初净权利金" v={r ? `${fmt(r.net * notional, 2)} ${c.quote}` : "—"} />
        <Note>{id === "ko-forward" ? "障碍腿用 vanna-volga 计入微笑页的报价,是近似价;" : "各腿波动率取自微笑页的报价;"}这是没有利润加点的中间价。</Note>
        {smile && <SmileNote smile={smile} />}
        {r && id === "ko-forward" && <VvNote vv={vv} capped={r.capped} />}
      </Card>

      <Card title="拆成期权腿">
        <Table label="期权腿" className="min-w-[19rem]" head={["客户", "行权价", "名义", "σ", `单价 ${c.quote}`]} rows={(r?.legs ?? []).map((l, i) => ({ key: String(i), cells: [
          `${l.qty > 0 ? "买" : "卖"}${l.cp === "call" ? "看涨" : "看跌"}${l.B ? "(敲出)" : ""}`, fmt(l.K, prec), fmtPct(Math.abs(l.qty), 1), Number.isFinite(l.sigma) ? fmtPct(l.sigma, 2) : "微笑", fmt(l.price, prec + 1)] }))} />
        {!r && <p className="py-6 text-center text-xs text-slate2">输入修正后显示。</p>}
        <Note>价格以 {c.quote} 计、每 1 {c.base};银行是对手方,方向相反。</Note>
      </Card>

      <Card title={`到期时的实际${buy ? "买" : "卖"}汇价格`} className="md:col-span-2">
        {chart && r ? (
          <>
            <Legend items={[{ color: "gold", label: kind.label }, { color: "steel", label: "不做套保", dash: true }, { color: "forest", label: "普通远期", dash: true }]} />
            <LineChart label="到期实际汇率" height={300} series={[{ pts: chart.rate, color: "gold", label: kind.label }]} overlays={[{ pts: chart.spot, color: "steel", dash: true }, { pts: chart.F, color: "forest", dash: true }]}
              xFmt={(x) => fmt(x, Math.min(prec, 3))} yFmt={(v) => fmt(v, Math.min(prec, 3))} xTitle="到期即期"
              marks={[...new Set(r.legs.map((l) => l.K))].map((k) => ({ x: k, label: `K ${fmt(k, prec)}`, color: "cloud" as const })).concat(id === "ko-forward" ? [{ x: B, label: `B ${fmt(B, prec)}`, color: "cloud" as const }] : [])} />
          </>
        ) : <p className="py-10 text-center text-xs text-slate2">输入修正后显示。</p>}
        <Note>{buy ? "线越低越好:买汇价格越低。" : "线越高越好:卖汇价格越高。"}{id === "ko-forward" ? "到期前碰过障碍的路径不在金线上。" : ""}</Note>
      </Card>
    </div>
  );
}
