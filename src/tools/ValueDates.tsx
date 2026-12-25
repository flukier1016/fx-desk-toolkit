/** 起息日与掉期点:即期日、标准期限日、期权到期日,以及零散日期的掉期点插值 */
import { useEffect, useMemo, useState } from "react";
import { addDays, diffDays, isWeekend, parseIso, toIso, today, weekday } from "../lib/dates";
import { FWD_TENORS, inCoverage, interpPoints, isGood, isHoliday, nextGood, optionDates, pairCal, spotDate, tenorDate, type PointNode } from "../lib/calendar";
import { HOLIDAY_END, HOLIDAY_START } from "../lib/holidays";
import { forwardRate, swapPoints } from "../lib/cip";
import { useKept, useMarket } from "../state/useMarket";
import { isRecord, load, num, save } from "../state/store";
import { workday } from "../state/volterm";
import { pairConv } from "../lib/conventions";
import { marketErrors } from "../lib/marketState";
import { fmt, fmtSigned, toTsv } from "../lib/format";
import { Btn, Card, CellInput, CopyBtn, DateField, Errors, FlashBtn, Note, Row, Table } from "../components/ui";

const SHOWN = FWD_TENORS.filter((t) => !["3W", "4M", "5M"].includes(t.label));
const wd = (d: number) => "日一二三四五六"[weekday(d)];
const day = (d: number) => (Number.isFinite(d) ? `${toIso(d)} 周${wd(d)}` : "—");
const cell = (d: number) => <>{toIso(d).slice(2)}<span className="hidden sm:inline"> 周{wd(d)}</span></>;
type Edits = Record<string, Record<string, number>>; // 货币对 → 期限 → 手填的掉期点
const KEY = "fx-dates-v1";
const parse = (r: unknown): Edits | null => !isRecord(r) ? null :
  Object.fromEntries(Object.entries(r).flatMap(([p, v]) => (isRecord(v) ? [[p, Object.fromEntries(Object.entries(v).filter(([, x]) => num(x) !== null)) as Record<string, number>]] : [])));

export default function ValueDates() {
  const { mkt, setMkt } = useMarket();
  const { S, rd, rf } = mkt;
  const c = pairConv(mkt.pair), prec = c.spotPrecision, cal = useMemo(() => pairCal(c.base, c.quote), [c]);

  const [tradeIso, setTradeIso] = useKept("dates.trade", toIso(workday(today())));
  const [edits, setEdits] = useState<Edits>(() => load(KEY, parse, {}));
  useEffect(() => save(KEY, edits), [edits]);
  const mine = edits[mkt.pair] ?? {};
  const trade = parseIso(tradeIso), errs = marketErrors(mkt, ["S", "rd", "rf"]);
  if (!Number.isFinite(trade)) errs.push("交易日没有填对");
  else if (isWeekend(trade)) errs.push("周末没有即期交易,换一个工作日");
  const ok = errs.length === 0;

  const spot = ok ? spotDate(trade, cal) : NaN, tom = ok ? nextGood(trade, cal) : NaN;
  const theo = (from: number, to: number) => swapPoints(S, forwardRate(S, rd, rf, diffDays(from, to) / 365, "continuous"), c.pipFactor);

  // 短端是一段一段的:ON 今天到明天,TN 明天到即期,SN 即期到次日;标准期限都从即期起算。交易日本身是假日就不能起息,没有 ON
  const open = ok && isGood(trade, cal), sn = ok ? nextGood(spot, cal) : NaN;
  const short = !ok ? [] : [
    ...(open ? [{ label: "ON", from: trade, to: tom }] : []), ...(tom < spot ? [{ label: "TN", from: tom, to: spot }] : []), { label: "SN", from: spot, to: sn },
  ];
  const std = !ok ? [] : SHOWN.map((t) => ({ label: t.label, from: spot, to: tenorDate(spot, t, cal), opt: optionDates(trade, t, cal) }));
  const has = (label: string) => Number.isFinite(mine[label]), typed = std.some((x) => has(x.label));
  // 手填和理论值不能混着插:填过标准期限,就只在即期和填过的几个点之间插
  const own: PointNode[] = [{ label: "即期", day: spot, pts: 0 }, ...(has("SN") ? [{ label: "SN", day: sn, pts: mine.SN }] : []), ...std.filter((x) => has(x.label)).map((x) => ({ label: x.label, day: x.to, pts: mine[x.label] }))];
  const between = (to: number) => (typed ? interpPoints(own, to)?.pts : undefined);
  const pts = (label: string, from: number, to: number) => (has(label) ? mine[label] : (label === "ON" || label === "TN" ? undefined : between(to)) ?? theo(from, to));
  const tn = tom < spot ? pts("TN", tom, spot) : 0;
  const nodes: PointNode[] = !ok ? [] : [
    ...(open ? [{ label: "今天", day: trade, pts: -(pts("ON", trade, tom) + tn) }] : []), ...(tom < spot ? [{ label: "明天", day: tom, pts: -tn }] : []),
    ...(typed ? own : [{ label: "即期", day: spot, pts: 0 }, { label: "SN", day: sn, pts: pts("SN", spot, sn) }, ...std.map((x) => ({ label: x.label, day: x.to, pts: theo(x.from, x.to) }))]),
  ];

  const [brokenIso, setBrokenIso] = useKept<string | null>("dates.broken", null); // null = 没动过;动过就原样留着,半截日期也不改写
  const broken = brokenIso !== null ? parseIso(brokenIso) : ok ? nextGood(addDays(spot, 44), cal) : NaN;
  const hit = ok ? interpPoints(nodes, broken) : null, last = nodes[nodes.length - 1], horizon = std[std.length - 1]?.to ?? NaN;
  const why = (d: number) => (isWeekend(d) ? "周末" : cal.ccys.filter((k) => isHoliday(k, d)).join("、") + " 假日");
  const holidays = useMemo(() => {
    const out: { d: number; ccys: string[] }[] = [];
    if (Number.isFinite(trade)) for (let d = trade; d <= addDays(trade, 400) && out.length < 8; d = addDays(d, 1)) { const k = cal.ccys.filter((x) => isHoliday(x, d)); if (k.length) out.push({ d, ccys: k }); }
    return out;
  }, [trade, cal]);

  const input = (label: string, from: number, to: number) => (
    <CellInput label={`${label} 掉期点`} step="0.1" value={mine[label] ?? NaN} placeholder={fmt(label === "ON" || label === "TN" ? theo(from, to) : between(to) ?? theo(from, to), 1)} onChange={(v) => setEdits((e) => ({ ...e, [mkt.pair]: { ...e[mkt.pair], [label]: v } }))} />
  );
  const front = (label: string, p: number) => (label === "SN" ? p : label === "ON" ? -(p + tn) : -p); // 短端各行相对即期的点数
  const outright = (p: number) => fmt(S + p / c.pipFactor, prec + 1);
  const tsv = () => toTsv([["期限", "起息日", "天数", "掉期点", "远期", "期权到期日", "期权交割日"], ...short.map((x) => { const p = pts(x.label, x.from, x.to); return [x.label, toIso(x.to), diffDays(x.from, x.to), p.toFixed(1), outright(front(x.label, p)), "", ""]; }), ...std.map((x) => { const p = pts(x.label, x.from, x.to); return [x.label, toIso(x.to), diffDays(spot, x.to), p.toFixed(1), outright(p), toIso(x.opt.expiry), toIso(x.opt.delivery)]; })]);

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card title="即期日">
        <DateField label="交易日" value={tradeIso} onChange={setTradeIso} />
        <Errors items={errs} />
        {ok && !open && <Note>{toIso(trade)} 是 {why(trade)},当天不能起息,所以没有 ON。</Note>}
        <div className="mt-2">
          <Row k="即期起息日" hint={`T+${cal.lag}`} v={day(spot)} tone="gold" />
          <Row k="实际间隔" v={ok ? `${diffDays(trade, spot)} 天` : "—"} />
          <Row k="看哪些假日" v={cal.ccys.length ? [...new Set([c.base, c.quote, "USD"])].join("、") : "只看周末"} />
        </div>
        <Note>美元假日落在 T+1 照样计数,落在交割日才顺延;CNH 按香港假日。</Note>
      </Card>

      <Card title="零散日期" className="lg:col-span-2">
        <div className="grid gap-4 sm:grid-cols-2">
          <DateField label="起息日" value={brokenIso ?? toIso(broken)} onChange={setBrokenIso} />
          <div>
            <Row k="掉期点" hint={hit && hit.lo !== hit.hi ? `${hit.lo.label} 与 ${hit.hi.label} 之间` : hit?.lo.label} v={hit ? `${fmtSigned(hit.pts, 1)} pips` : "—"} tone="gold" />
            <Row k="远期" v={hit ? outright(hit.pts) : "—"} />
            <Row k="距即期" v={ok && Number.isFinite(broken) ? `${diffDays(spot, broken)} 天` : "—"} />
          </div>
        </div>
        {ok && Number.isFinite(broken) && !isGood(broken, cal) && <Errors items={[`${toIso(broken)} 是 ${why(broken)},不能交割;往后第一个可交割日是 ${toIso(nextGood(broken, cal))}`]} />}
        {ok && !hit && <Errors items={[Number.isFinite(broken) ? `只在 ${toIso(nodes[0].day)} 到 ${toIso(last.day)}(${last.label})之间插值,不外推` : "起息日没有填对"]} />}
        <div className="mt-3"><FlashBtn disabled={!hit || broken <= spot} done="✓ 已写入" action={() => setMkt({ T: diffDays(spot, broken) / 365 })}>把天数写进全局期限 T</FlashBtn></div>
        <Note>相邻两个标准日之间按天数线性插值;跨年、跨季末的跳点要自己另加。</Note>
      </Card>

      <Card title="期限表" className="lg:col-span-3" actions={<><CopyBtn text={tsv} disabled={!ok}>复制到 Excel</CopyBtn><Btn disabled={!edits[mkt.pair]} onClick={() => setEdits(({ [mkt.pair]: _, ...rest }) => rest)}>恢复理论点数</Btn></>}>
        <Table label="期限表" className="min-w-[36rem]" head={["期限", "起息日", "天数", "掉期点 pips", `远期 ${c.quote}`, "期权到期日", "期权交割日"]} rows={[
          ...short.map((x) => { const p = pts(x.label, x.from, x.to); return { key: x.label, cells: [x.label, cell(x.to), diffDays(x.from, x.to), input(x.label, x.from, x.to), outright(front(x.label, p)), "", ""] }; }),
          ...std.map((x) => ({ key: x.label, cells: [x.label, cell(x.to), diffDays(spot, x.to), input(x.label, x.from, x.to), outright(pts(x.label, x.from, x.to)), cell(x.opt.expiry), cell(x.opt.delivery)] })),
        ]} />
        <Note>{typed ? "填过的期限之间按天数插值,范围以外才用顶部利率算的理论值。" : "掉期点留空就用顶部利率算的理论值。"}ON、TN 两行的远期是前一端(今天、明天)的全价。</Note>
      </Card>

      <Card title="接下来的假日" className="lg:col-span-3">
        {holidays.length
          ? <ul className="flex flex-wrap gap-2 text-xs">{holidays.map((h) => <li key={h.d} className="rounded-md border border-line bg-panel2 px-2.5 py-1.5 font-mono text-cloud">{day(h.d)} <span className="text-slate2">{h.ccys.join("、")}</span></li>)}</ul>
          : <p className="text-xs text-slate2">{cal.ccys.length ? "假日表范围内没有了。" : "自定义货币对没有假日表。"}</p>}
        <Note>{ok && !inCoverage(trade) ? `假日表从 ${HOLIDAY_START} 开始、到 ${HOLIDAY_END} 为止,交易日在范围之外,日期只剔除了周末。` : ok && !inCoverage(horizon) ? `假日表只到 ${HOLIDAY_END},更晚的日期只剔除了周末。` : `假日取自各央行和政府网站,覆盖到 ${HOLIDAY_END};临时休市以清算所通知为准。`}</Note>
      </Card>
    </div>
  );
}
