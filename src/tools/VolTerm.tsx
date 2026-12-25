/** 波动率期限结构:总方差插值,可给周末和事件日加权;读零散到期日的 σ 与任意两日之间的远期 σ */
import { useEffect, useMemo, useState } from "react";
import { addDays, diffDays, isWeekend, parseIso, toIso, today, weekday } from "../lib/dates";
import { FWD_TENORS, optionDates, pairCal } from "../lib/calendar";
import { buildVolCurve, type VolNode } from "../lib/volterm";
import { useMarket } from "../state/useMarket";
import { isRecord, load, num, save } from "../state/store";
import { pairConv } from "../lib/conventions";
import { fmt, fmtPct, toTsv } from "../lib/format";
import { Btn, Card, CellInput, CopyBtn, DateField, Errors, Field, FlashBtn, Note, RemoveBtn, Row, Table } from "../components/ui";
import { Legend, LineChart } from "../components/chart";

const TEN = FWD_TENORS.filter((t) => ["1W", "2W", "1M", "2M", "3M", "6M", "9M", "1Y"].includes(t.label));
const SHAPE: Record<string, number> = { "1W": 0.9, "2W": 0.93, "1M": 0.96, "2M": 0.98, "3M": 1, "6M": 1.04, "9M": 1.06, "1Y": 1.08 };
interface Ev { iso: string; weight: number }
interface Saved { vols: Record<string, Record<string, number>>; weekend: number; events: Ev[] }
const KEY = "fx-volterm-v1";
const parse = (r: unknown): Saved | null => !isRecord(r) ? null : {
  vols: isRecord(r.vols) ? Object.fromEntries(Object.entries(r.vols).flatMap(([p, v]) => (isRecord(v) ? [[p, Object.fromEntries(Object.entries(v).filter(([, x]) => num(x) !== null)) as Record<string, number>]] : []))) : {},
  weekend: num(r.weekend) ?? 0.3,
  events: Array.isArray(r.events) ? r.events.flatMap((e) => (isRecord(e) && typeof e.iso === "string" && num(e.weight) !== null ? [{ iso: e.iso, weight: e.weight as number }] : [])).slice(0, 6) : [],
};
const wd = (d: number) => "日一二三四五六"[weekday(d)];
const workday = (d: number) => { while (isWeekend(d)) d = addDays(d, 1); return d; };

export default function VolTerm() {
  const { mkt, setMkt } = useMarket();
  const c = pairConv(mkt.pair), cal = useMemo(() => pairCal(c.base, c.quote), [c]);
  const [st, setSt] = useState<Saved>(() => load(KEY, parse, { vols: {}, weekend: 0.3, events: [] }));
  useEffect(() => save(KEY, st), [st]);
  const mine = st.vols[mkt.pair] ?? {};
  const sample = (label: string) => +(mkt.sigma * 100 * SHAPE[label]).toFixed(2);
  const volOf = (label: string) => (mine[label] > 0 ? mine[label] : sample(label));

  const [asofIso, setAsof] = useState(() => toIso(workday(today())));
  const asof = parseIso(asofIso);
  const [fromIso, setFrom] = useState(""), [toIsoStr, setTo] = useState("");

  const nodes: VolNode[] = Number.isFinite(asof) && !isWeekend(asof) ? TEN.map((t) => ({ label: t.label, day: optionDates(asof, t, cal).expiry, vol: volOf(t.label) / 100 })) : [];
  const evs = st.events.filter((e) => Number.isFinite(parseIso(e.iso)) && e.weight >= 0);
  const curve = nodes.length ? buildVolCurve(asof, nodes, st.weekend, new Map(evs.map((e) => [parseIso(e.iso), e.weight]))) : null;

  const errs: string[] = [];
  if (!Number.isFinite(asof)) errs.push("起算日没有填对");
  else if (isWeekend(asof)) errs.push("起算日要选工作日");
  if (!(mkt.sigma > 0)) errs.push("顶部的波动率 σ 要填正数");
  if (!(st.weekend >= 0)) errs.push("周末权重要填 0 或正数");
  if (curve?.broken.length) errs.push(`${curve.broken.map((n) => n.label).join("、")} 的总方差低于前一个期限,远期波动率不存在:检查是不是填错`);

  const from = fromIso ? parseIso(fromIso) : asof, to = toIsoStr ? parseIso(toIsoStr) : addDays(asof, 45);
  const spotVol = curve && to > asof ? curve.vol(to) : NaN, fwd = curve && from >= asof && to > from ? curve.fwdVol(from, to) : NaN;
  const dayMove = (d: number) => (curve && d > asof ? Math.sqrt(Math.max(0, curve.variance(d) - curve.variance(addDays(d, -1)))) : NaN);

  const lastDay = nodes.length ? nodes[nodes.length - 1].day : asof;
  const chart = !curve ? null : {
    vol: Array.from({ length: diffDays(asof, lastDay) }, (_, i) => i + 1).filter((i) => !isWeekend(addDays(asof, i))).map((i): [number, number] => [i, curve.vol(addDays(asof, i))]), // 期权不在周末到期
    fwd: nodes.flatMap((n, i): [number, number][] => { const a = i ? nodes[i - 1].day : asof, f = curve.fwdVol(a, n.day); return [[diffDays(asof, a), f], [diffDays(asof, n.day), f]]; }),
  };
  const setVol = (label: string, v: number) => setSt((s) => ({ ...s, vols: { ...s.vols, [mkt.pair]: { ...s.vols[mkt.pair], [label]: v } } }));
  const setEv = (i: number, patch: Partial<Ev>) => setSt((s) => ({ ...s, events: s.events.map((e, j) => (j === i ? { ...e, ...patch } : e)) }));
  const prev = (i: number) => (i ? nodes[i - 1].day : asof);
  const tsv = () => toTsv([["期限", "到期日", "天数", "σ%", "本段远期σ%"], ...nodes.map((n, i) => [n.label, toIso(n.day), diffDays(asof, n.day), (n.vol * 100).toFixed(3), (curve!.fwdVol(prev(i), n.day) * 100).toFixed(3)])]);

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="ATM 报价" actions={<><CopyBtn text={tsv} disabled={!curve}>复制到 Excel</CopyBtn><Btn disabled={!st.vols[mkt.pair]} onClick={() => setSt((s) => { const { [mkt.pair]: _, ...rest } = s.vols; return { ...s, vols: rest }; })}>恢复示例</Btn></>}>
        <div className="mb-3 grid grid-cols-2 gap-3">
          <DateField label="起算日" value={asofIso} onChange={setAsof} />
          <Field label="周末权重(工作日 = 1)" value={st.weekend} onChange={(v) => setSt((s) => ({ ...s, weekend: v }))} step="0.1" min={0} />
        </div>
        <Table label="ATM 期限结构" className="min-w-[19rem]" head={["期限", "到期日", "天数", "σ %", "本段远期 σ"]} rows={nodes.map((n, i) => ({ key: n.label, cells: [
          n.label, <>{toIso(n.day).slice(2)}<span className="hidden sm:inline"> 周{wd(n.day)}</span></>, diffDays(asof, n.day),
          <CellInput key="v" label={`${n.label} 波动率`} width="w-16" value={mine[n.label] ?? NaN} placeholder={fmt(sample(n.label), 2)} onChange={(v) => setVol(n.label, v)} />,
          <span key="f" className={curve && !Number.isFinite(curve.fwdVol(prev(i), n.day)) ? "text-crimson" : ""}>{curve ? fmtPct(curve.fwdVol(prev(i), n.day), 2) : "—"}</span>] }))} />
        <Errors items={errs} />
        <Note>没填的格子按顶部 σ 给一条示例形状;到期日按交易日历推算。</Note>
      </Card>

      <div className="grid content-start gap-4">
        <Card title="任意到期日">
          <div className="grid grid-cols-2 gap-3">
            <DateField label="起始日" value={toIso(from)} onChange={setFrom} />
            <DateField label="到期日" value={toIso(to)} onChange={setTo} />
          </div>
          <div className="mt-2">
            <Row k="从起算日到到期日的 σ" hint={Number.isFinite(to) && to > asof ? `${diffDays(asof, to)} 天` : undefined} v={fmtPct(spotVol, 3)} tone="gold" />
            <Row k="起始日到到期日的远期 σ" hint={to > from ? `${diffDays(from, to)} 天` : undefined} v={fmtPct(fwd, 3)} />
            <Row k="到期日当天的 1σ 波动" v={Number.isFinite(dayMove(to)) ? `${fmt(dayMove(to) * mkt.S * c.pipFactor, 0)} pips(${fmtPct(dayMove(to), 3)})` : "—"} />
          </div>
          <div className="mt-3"><FlashBtn disabled={!(spotVol > 0)} done="✓ 已写入" action={() => setMkt({ sigma: +spotVol.toFixed(8), T: diffDays(asof, to) / 365 })}>写进全局 σ 和期限 T</FlashBtn></div>
          <Note>最后一个期限之后沿用最后一段的远期方差率。</Note>
        </Card>
        <Card title="事件日" actions={<Btn disabled={st.events.length >= 6 || !Number.isFinite(asof)} onClick={() => setSt((s) => ({ ...s, events: [...s.events, { iso: toIso(workday(addDays(asof, 14))), weight: 3 }] }))}>+ 加一天</Btn>}>
          {st.events.length === 0 && <p className="text-xs text-slate2">央行议息、非农、选举这类日子可以给更高的权重。</p>}
          <div className="grid gap-3">
            {st.events.map((e, i) => (
              <div key={i} className="grid grid-cols-[1fr_6rem_auto] items-end gap-2">
                <DateField label={`事件 ${i + 1}`} value={e.iso} onChange={(v) => setEv(i, { iso: v })} />
                <Field label="权重" value={e.weight} onChange={(v) => setEv(i, { weight: v })} step="0.5" min={0} />
                <RemoveBtn label={`删除事件 ${i + 1}`} onClick={() => setSt((s) => ({ ...s, events: s.events.filter((_, j) => j !== i) }))} />
                <p className="col-span-3 -mt-1 text-xs text-slate2">当天 1σ 波动 {Number.isFinite(dayMove(parseIso(e.iso))) ? `${fmt(dayMove(parseIso(e.iso)) * mkt.S * c.pipFactor, 0)} pips` : "—(要晚于起算日)"}</p>
              </div>
            ))}
          </div>
          <Note>权重 3 表示那天的方差是普通工作日的 3 倍;它只改变节点之间的分布,不改变你填的报价。</Note>
        </Card>
      </div>

      <Card title="曲线" className="md:col-span-2">
        {chart ? (
          <>
            <Legend items={[{ color: "gold", label: "到该日的 σ" }, { color: "steel", label: "各段远期 σ", dash: true }]} />
            <LineChart label="波动率期限结构" height={280} series={[{ pts: chart.vol, color: "gold", label: "σ" }]} overlays={[{ pts: chart.fwd, color: "steel", dash: true }]}
              xFmt={(x) => `${fmt(x, 0)} 天`} yFmt={(v) => fmtPct(v, 2)} xTicks={nodes.filter((n) => ["1M", "3M", "6M", "9M", "1Y"].includes(n.label)).map((n) => ({ x: diffDays(asof, n.day), label: n.label }))}
              dots={nodes.map((n) => ({ x: diffDays(asof, n.day), y: n.vol, color: "gold" }))}
              marks={evs.filter((e) => parseIso(e.iso) > asof && parseIso(e.iso) <= lastDay).map((e) => ({ x: diffDays(asof, parseIso(e.iso)), label: e.iso.slice(5), color: "plum" }))} />
          </>
        ) : <p className="py-10 text-center text-xs text-slate2">先把上面的输入填完整。</p>}
      </Card>
    </div>
  );
}
