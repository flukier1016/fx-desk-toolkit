/** 波动率期限结构:总方差插值,可给周末和事件日加权;读零散到期日的 σ 与任意两日之间的远期 σ */
import { useMemo } from "react";
import { addDays, diffDays, isWeekend, parseIso, toIso, today, weekday } from "../lib/dates";
import { nextGood, optionDates, pairCal } from "../lib/calendar";
import { buildVolCurve } from "../lib/volterm";
import { useKept, useMarket } from "../state/useMarket";
import { useStored } from "../state/useStored";
import { eventMap, KEY, loadVolTerm, pillars, quoted, TEN, validEvents, workday, type Ev, type Saved } from "../state/volterm";
import { pairConv } from "../lib/conventions";
import { marketErrors } from "../lib/marketState";
import { fmt, fmtPct, plain, toTsv } from "../lib/format";
import { Btn, Card, CellInput, CopyBtn, DateField, Errors, Field, FlashBtn, Note, RemoveBtn, Row, Table } from "../components/ui";
import { Legend, LineChart } from "../components/chart";

const wd = (d: number) => "日一二三四五六"[weekday(d)];

export default function VolTerm() {
  const { mkt, setMkt } = useMarket();
  const c = pairConv(mkt.pair), cal = useMemo(() => pairCal(c.base, c.quote), [c]);
  const [st, setSt] = useStored<Saved>(KEY, loadVolTerm);
  const mine = st.vols[mkt.pair] ?? {};

  const [asofIso, setAsof] = useKept("volterm.asof", toIso(workday(today())));
  const asof = parseIso(asofIso);
  const [fromIso, setFrom] = useKept<string | null>("volterm.from", null), [toIsoStr, setTo] = useKept<string | null>("volterm.to", null); // null = 没动过,用默认日期;动过就原样留着,半截日期也不改写

  const nodes = pillars(st, mkt, asof, cal), filled = quoted(st, mkt.pair);
  const rows = nodes.length ? TEN.map((t) => ({ label: t.label, day: optionDates(asof, t, cal).expiry })) : [];
  const evs = validEvents(st);
  const noTop = marketErrors(mkt, filled ? [] : ["sigma", "T"]); // 填过报价就用不到顶部的 σ 和 T
  const curve = nodes.length && !noTop.length ? buildVolCurve(asof, nodes, st.weekend, eventMap(evs)) : null;

  const errs: string[] = [];
  if (!Number.isFinite(asof)) errs.push("起算日没有填对");
  else if (isWeekend(asof)) errs.push("起算日要选工作日");
  errs.push(...marketErrors(mkt, ["S"]), ...noTop);
  if (!(st.weekend >= 0)) errs.push("周末权重要填 0 或正数");
  const wrong = TEN.filter((t) => Number.isFinite(mine[t.label]) && !(mine[t.label] > 0));
  if (wrong.length) errs.push(`${wrong.map((t) => t.label).join("、")} 的波动率要填正数,现在没有采用`);
  const unset = st.events.flatMap((e, i) => (Number.isFinite(parseIso(e.iso)) && e.weight >= 0 ? [] : [i + 1]));
  if (unset.length) errs.push(`事件 ${unset.join("、")} 的日期或权重没有填好,现在没有计入`);
  if (curve?.broken.length) errs.push(`${curve.broken.map((n) => n.label).join("、")} 的总方差低于前一个期限,远期波动率不存在:检查是不是填错`);

  const from = fromIso === null ? asof : parseIso(fromIso), to = toIsoStr !== null ? parseIso(toIsoStr) : Number.isFinite(asof) ? nextGood(addDays(asof, 44), cal) : NaN;
  const spotVol = curve && to > asof ? curve.vol(to) : NaN, fwd = curve && from >= asof && to > from ? curve.fwdVol(from, to) : NaN;
  const dayMove = (d: number) => (curve && d > asof ? Math.sqrt(Math.max(0, curve.variance(d) - curve.variance(addDays(d, -1)))) : NaN);

  const lastDay = nodes.length ? nodes[nodes.length - 1].day : asof;
  const chart = !curve ? null : {
    vol: Array.from({ length: diffDays(asof, lastDay) }, (_, i) => i + 1).filter((i) => !isWeekend(addDays(asof, i))).map((i): [number, number] => [i, curve.vol(addDays(asof, i))]), // 期权不在周末到期
    fwd: nodes.flatMap((n, i): [number, number][] => { const a = i ? nodes[i - 1].day : asof, f = curve.fwdVol(a, n.day); return [[diffDays(asof, a), f], [diffDays(asof, n.day), f]]; }),
  };
  const setVol = (label: string, v: number) => setSt((s) => ({ ...s, vols: { ...s.vols, [mkt.pair]: { ...s.vols[mkt.pair], [label]: v } } }));
  const setEv = (i: number, patch: Partial<Ev>) => setSt((s) => ({ ...s, events: s.events.map((e, j) => (j === i ? { ...e, ...patch } : e)) }));
  const prev = (i: number) => (i ? rows[i - 1].day : asof), fwdAt = (i: number) => (curve && rows[i].day > prev(i) ? curve.fwdVol(prev(i), rows[i].day) : NaN);
  const tsv = () => toTsv([["期限", "到期日", "天数", "σ%", "本段远期σ%"], ...rows.map((n, i) => [n.label, toIso(n.day), diffDays(asof, n.day), plain(curve!.vol(n.day) * 100, 3), plain(fwdAt(i) * 100, 3)])]);

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="ATM 报价" actions={<><CopyBtn text={tsv} disabled={!curve}>复制到 Excel</CopyBtn><Btn disabled={!st.vols[mkt.pair]} onClick={() => setSt((s) => { const { [mkt.pair]: _, ...rest } = s.vols; return { ...s, vols: rest }; })}>恢复示例</Btn></>}>
        <div className="mb-3 grid grid-cols-2 gap-3">
          <DateField label="起算日" value={asofIso} onChange={setAsof} />
          <Field label="周末权重(工作日 = 1)" value={st.weekend} onChange={(v) => setSt((s) => ({ ...s, weekend: v }))} step="0.1" min={0} />
        </div>
        <Table label="ATM 期限结构" className="min-w-[19rem]" head={["期限", "到期日", "天数", "σ %", "本段远期 σ"]} rows={rows.map((n, i) => ({ key: n.label, cells: [
          n.label, <>{toIso(n.day).slice(2)}<span className="hidden sm:inline"> 周{wd(n.day)}</span></>, diffDays(asof, n.day),
          <CellInput key="v" label={`${n.label} 波动率`} step="0.05" width="w-16" value={mine[n.label] ?? NaN} placeholder={curve ? fmt(curve.vol(n.day) * 100, 2) : ""} onChange={(v) => setVol(n.label, v)} />,
          fmtPct(fwdAt(i), 2)] }))} />
        <Errors items={errs} />
        <Note>{filled ? "只用填过的期限,灰字是插值出来的。" : "还没填报价:这是一条穿过顶部 σ 的示例曲线。"}到期日按交易日历推算。</Note>
      </Card>

      <div className="grid content-start gap-4">
        <Card title="任意到期日">
          <div className="grid grid-cols-2 gap-3">
            <DateField label="起始日" value={fromIso ?? toIso(from)} onChange={setFrom} />
            <DateField label="到期日" value={toIsoStr ?? toIso(to)} onChange={setTo} />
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
          <Note>权重 3 表示那天的方差是普通工作日的 3 倍;纽约 14:00 公布的议息晚于 10:00 的到期截止,要填下一个工作日。</Note>
        </Card>
      </div>

      <Card title="曲线" className="md:col-span-2">
        {chart ? (
          <>
            <Legend items={[{ color: "gold", label: "到该日的 σ" }, { color: "steel", label: "各段远期 σ", dash: true }]} />
            <LineChart label="波动率期限结构" height={280} series={[{ pts: chart.vol, color: "gold", label: "σ" }]} overlays={[{ pts: chart.fwd, color: "steel", dash: true }]}
              xFmt={(x) => `${fmt(x, 0)} 天`} yFmt={(v) => fmtPct(v, 2)} xTicks={rows.filter((n) => ["1M", "3M", "6M", "9M", "1Y"].includes(n.label)).map((n) => ({ x: diffDays(asof, n.day), label: n.label }))}
              dots={nodes.map((n) => ({ x: diffDays(asof, n.day), y: n.vol, color: "gold" }))}
              marks={evs.filter((e) => parseIso(e.iso) > asof && parseIso(e.iso) <= lastDay).map((e) => ({ x: diffDays(asof, parseIso(e.iso)), label: e.iso.slice(5), color: "plum" }))} />
          </>
        ) : <p className="py-10 text-center text-xs text-slate2">先把上面的输入填完整。</p>}
      </Card>
    </div>
  );
}
