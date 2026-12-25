/** 风险阶梯:整本头寸按标准期限拆 vega,按即期情景重估损益、delta 和 gamma */
import { useEffect, useMemo, useState } from "react";
import { addDays, toIso, today, weekday } from "../lib/dates";
import { pairCal } from "../lib/calendar";
import { buildVolCurve } from "../lib/volterm";
import { lines, pillarLadder, spotLadder, type SpotRow } from "../lib/ladders";
import { valueBook, type Position } from "../lib/book";
import { useMarket } from "../state/useMarket";
import { BOOK_KEY, loadBook } from "../state/bookStore";
import { isRecord, load, num, oneOf, save } from "../state/store";
import { useOtherTab } from "../state/useStored";
import { eventMap, KEY as TERM_KEY, loadVolTerm, pillars, quoted, validEvents, workday } from "../state/volterm";
import { pairConv } from "../lib/conventions";
import { marketErrors, PRICING } from "../lib/marketState";
import { decimals, fmt, fmtPct, fmtSigned, plain, toTsv } from "../lib/format";
import { Card, CopyBtn, Errors, Field, Note, Seg, Select, Table } from "../components/ui";
import { Legend, LineChart } from "../components/chart";

const KEY = "fx-risk-ladder-v1";
type Metric = "pnl" | "delta" | "gamma" | "vega";
interface Saved { vol: "curve" | "trade"; stepPct: number; n: number; metric: Metric }
const DEFAULTS: Saved = { vol: "curve", stepPct: 0.5, n: 9, metric: "pnl" };
const parse = (r: unknown): Saved | null => isRecord(r) ? {
  vol: oneOf(r.vol, ["curve", "trade"]) ?? DEFAULTS.vol, stepPct: num(r.stepPct) ?? DEFAULTS.stepPct, n: num(r.n) ?? DEFAULTS.n,
  metric: oneOf(r.metric, ["pnl", "delta", "gamma", "vega"]) ?? DEFAULTS.metric,
} : null;

/** 示例头寸:近月卖跨式、远月买跨式,再加两条虚值腿。天数、方向、类型、行权价离即期几个标准差、名义 */
const SAMPLE: [number, Position["side"], Position["cp"], number, number][] = [
  [14, "sell", "call", 0, 1e7], [14, "sell", "put", 0, 1e7], [45, "buy", "call", 0.7, 1.5e7],
  [182, "buy", "call", 0, 1.5e7], [182, "buy", "put", 0, 1.5e7], [330, "sell", "put", -0.7, 1e7],
];
const tone = (x: number) => (Math.abs(x) < 0.5 ? "text-cloud" : x > 0 ? "text-forest" : "text-crimson");
const Num = ({ v }: { v: number }) => <span className={tone(v)}>{fmt(v, 0)}</span>;

export default function RiskLadder() {
  const { mkt } = useMarket();
  const c = pairConv(mkt.pair), prec = c.spotPrecision, cal = useMemo(() => pairCal(c.base, c.quote), [c]);
  const asof = workday(today());
  const [s, setS] = useState<Saved>(() => load(KEY, parse, DEFAULTS));
  const set = (patch: Partial<Saved>) => setS((x) => ({ ...x, ...patch }));
  useEffect(() => save(KEY, s), [s]);
  const [book, setBook] = useState(() => loadBook(mkt)), [term, setTerm] = useState(loadVolTerm);
  useOtherTab(BOOK_KEY, () => setBook(loadBook(mkt))); useOtherTab(TERM_KEY, () => setTerm(loadVolTerm())); // 只读:另一个标签页记了头寸、改了报价,这边跟着变

  const errs = marketErrors(mkt, PRICING), hn = Math.min(10, Math.max(1, Math.floor(s.n / 2)));
  if (!(s.stepPct > 0 && s.n >= 3)) errs.push("档距要为正,档数至少 3");
  else if ((hn * s.stepPct) / 100 >= 1) errs.push("即期下跌幅度到了 100%,缩小档距或档数");
  const filled = quoted(term, mkt.pair), nodes = pillars(term, mkt, asof, cal, true), curve = mkt.sigma > 0 ? buildVolCurve(asof, nodes, term.weekend, eventMap(validEvents(term))) : null;
  if (mkt.sigma > 0 && !curve) errs.push("期限结构页的设置有误,先去那一页改好");
  if (curve?.broken.length) errs.push(`期限结构里 ${curve.broken.map((n) => n.label).join("、")} 的总方差低于前一个期限,远期波动率不存在`);

  const own = useMemo(() => valueBook(book, mkt, asof), [book, mkt, asof]), live = own.filter((r) => r.status === "live").length, demo = live === 0;
  const sample = useMemo(() => SAMPLE.map(([d, side, cp, z, notional], i): Position => ({
    id: `sample-${i}`, ts: 0, pair: mkt.pair, side, cp, notional, sigma: mkt.sigma, note: "", expiry: toIso(workday(addDays(asof, d))),
    K: +(mkt.S * Math.exp(z * mkt.sigma * Math.sqrt(d / 365))).toFixed(prec),
  })), [mkt, asof, prec]);

  const ok = errs.length === 0 && curve !== null;
  const ls = ok ? lines(demo ? sample : book, mkt, asof, (p, day) => (s.vol === "trade" ? p.sigma : filled ? curve.vol(day) : mkt.sigma)) : [];
  const pil = ok ? pillarLadder(ls, mkt, asof, nodes, curve) : [];
  const shocks = Array.from({ length: 2 * hn + 1 }, (_, i) => ((i - hn) * s.stepPct) / 100);
  const spot = ok ? spotLadder(ls, mkt, shocks) : [], base = spot[hn];
  const sumOf = (k: "vega" | "weighted" | "gamma" | "theta" | "n") => pil.reduce((a, r) => a + r[k], 0);
  const maxVega = Math.max(...pil.map((r) => Math.abs(r.vega)), 1e-9), late = pil.length > 0 && pil[pil.length - 1].n > 0;
  const off = base && Math.abs(sumOf("vega") - base.vega) > 0.02 * pil.reduce((a, r) => a + Math.abs(r.vega), 0);

  const METRICS: { value: Metric; label: string; unit: string }[] = [
    { value: "pnl", label: "损益", unit: c.quote }, { value: "delta", label: "Delta", unit: c.base },
    { value: "gamma", label: "Gamma", unit: `${c.base},即期动 1%` }, { value: "vega", label: "Vega", unit: `${c.quote},每 1% 波动率` },
  ];
  const cur = METRICS.find((x) => x.value === s.metric)!;
  const fine = ok ? spotLadder(ls, mkt, Array.from({ length: 121 }, (_, i) => ((i / 60 - 1) * hn * s.stepPct) / 100)) : [];
  const near = [...new Map(ls.filter((l) => l.days <= 31).map((l) => [l.p.K, l])).values()].slice(0, 6);

  const hedge = (r: SpotRow) => base.delta - r.delta; // 回到当前 delta 要做的即期
  const tsvPillar = () => toTsv([["期限点", "到期日", "σ%", "笔数", `Vega(${c.quote})`, `折 3M Vega(${c.quote})`, `Gamma(${c.base})`, `Theta(${c.quote})`],
    ...pil.map((r, i) => [r.label, nodes[i] ? toIso(nodes[i].day) : "", nodes[i] ? plain(nodes[i].vol * 100, 3) : "", r.n, ...(nodes[i] ? [plain(r.vega, 0), plain(r.weighted, 0)] : ["", ""]), plain(r.gamma, 0), plain(r.theta, 0)]),
    ["合计", "", "", sumOf("n"), ...(["vega", "weighted", "gamma", "theta"] as const).map((k) => plain(sumOf(k), 0))]]);
  const tsvSpot = () => toTsv([["即期", "变动%", `损益(${c.quote})`, `对冲后损益(${c.quote})`, `Delta(${c.base})`, `对冲(${c.base})`, `Gamma(${c.base})`, `Vega(${c.quote})`, `Theta(${c.quote})`],
    ...spot.map((r) => [plain(r.S, prec), plain(r.shock * 100, decimals(s.stepPct, 2)), ...[r.pnl, r.hedged, r.delta, hedge(r), r.gamma, r.vega, r.theta].map((x) => plain(x, 0))])]);

  return (
    <div className="grid gap-4">
      <Card title="设置">
        <div className="grid grid-cols-2 items-end gap-3 md:grid-cols-4">
          <Seg label="估值用的波动率" value={s.vol} onChange={(vol) => set({ vol })} className="col-span-2" options={[{ value: "curve", label: filled ? "期限结构的 σ" : `顶部 σ ${fmtPct(mkt.sigma, 1)}` }, { value: "trade", label: "各笔成交 σ" }]} />
          <Field label="即期档距" value={s.stepPct} onChange={(stepPct) => set({ stepPct })} step="0.1" suffix="%" min={0} />
          <Field label="即期档数(奇数)" value={s.n} onChange={(n) => set({ n })} step="2" min={3} max={21} />
        </div>
        <Errors items={errs} />
        <Note>{demo ? <><b className="text-gold">示例头寸</b>:头寸簿里没有能估值的 {mkt.pair} 头寸,这里先用 6 笔示例演示,不会写进头寸簿。</> : <>用头寸簿里能估值的 {live} 笔 {mkt.pair} 头寸,估值日 {toIso(asof)}(周{"日一二三四五六"[weekday(asof)]})。</>}{!filled && `期限结构页还没填 ${mkt.pair} 的报价,各期限都取顶部的 σ。`}</Note>
      </Card>

      {ok && base && <>
        <Card title="按期限拆 Vega" actions={<CopyBtn text={tsvPillar}>复制到 Excel</CopyBtn>}>
          <Table label="期限阶梯" className="min-w-[46rem]" head={["期限点", "到期日", `Vega ${c.quote}`, "折 3M Vega", `Gamma ${c.base}`, `Theta ${c.quote}`, "笔数", "σ", <span key="b" className="block w-32 text-left">Vega 分布</span>]}
            rows={[...pil.map((r, i) => ({ key: r.label, cells: [
              r.label, nodes[i] ? toIso(nodes[i].day).slice(2) : "—",
              nodes[i] ? <Num key="v" v={r.vega} /> : "—", nodes[i] ? <Num key="w" v={r.weighted} /> : "—", r.n ? <Num key="g" v={r.gamma} /> : "—", r.n ? <Num key="t" v={r.theta} /> : "—", r.n || "—", nodes[i] ? fmtPct(nodes[i].vol, 2) : "—",
              <span key="b" className="relative block h-3 w-32" aria-hidden="true">
                <span className="absolute inset-y-0 left-1/2 border-l border-slate2/60" />
                <span className="absolute inset-y-0 rounded-sm" style={{ background: `var(--color-${r.vega >= 0 ? "forest" : "crimson"})`, width: `${(Math.abs(r.vega) / maxVega) * 50}%`, [r.vega >= 0 ? "left" : "right"]: "50%" }} />
              </span>] })),
            { key: "total", strong: true, cells: ["合计", "", fmt(sumOf("vega"), 0), fmt(sumOf("weighted"), 0), fmt(sumOf("gamma"), 0), fmt(sumOf("theta"), 0), sumOf("n"), "", ""] }]} />
          <Note>{s.vol === "trade" ? "估值用各笔成交 σ,曲线只决定每笔 Vega 分到哪几个期限点。" : "Vega 是只动这一个期限点的 σ、每 1% 对应的损益(线性,不含凸性);夹在两点之间到期的头寸,按曲线插值分给两边。"}折 3M 是每笔按自己的天数乘 √(91 ÷ 天数);笔数、Gamma 和 Theta 按到期日归段。</Note>
          {off && <Note>合计和整本平移 1% 的 Vega({fmt(base.vega, 0)})不同:期限点抬 1%,中间日子的 σ 因周末权重和曲线斜率不一定正好动 1%。</Note>}
          {late && <Note>{nodes.length > 1 ? `${nodes[nodes.length - 1].label} 以后到期的头寸沿用最后一段的远期方差率,所以会在 ${nodes[nodes.length - 2].label} 上出现反方向的 Vega。` : `只填了 ${nodes[0].label} 一个期限点,更晚到期的头寸 Vega 也全部记在这里。`}</Note>}
        </Card>

        <Card title="按即期重估" actions={<CopyBtn text={tsvSpot}>复制到 Excel</CopyBtn>}>
          <Table label="即期阶梯" className="min-w-[52rem]" head={["即期", "变动", `损益 ${c.quote}`, "对冲后损益", `Delta ${c.base}`, `对冲 ${c.base}`, `Gamma ${c.base}`, `Vega ${c.quote}`, `Theta ${c.quote}`]}
            rows={spot.map((r) => { const h = hedge(r); return { key: String(r.shock), strong: r.shock === 0, cells: [
              fmt(r.S, prec), `${fmtSigned(r.shock * 100, decimals(s.stepPct, 2))}%`, <Num key="p" v={r.pnl} />, <Num key="h" v={r.hedged} />, <Num key="d" v={r.delta} />, Math.abs(h) < 0.5 ? "—" : `${h > 0 ? "买" : "卖"} ${fmt(Math.abs(h), 0)}`,
              <Num key="g" v={r.gamma} />, <Num key="v" v={r.vega} />, <Num key="t" v={r.theta} />] }; })} />
          <Note>“对冲后损益”是先按现价对冲掉现有 delta、途中不再调整的结果;“对冲 {c.base}”是走到这一格时要买卖多少才能回到现在的 delta。</Note>
        </Card>

        <Card title={`${cur.label}随即期(${cur.unit})`} actions={<Select label={<span className="sr-only">曲线指标</span>} value={s.metric} onChange={(metric) => set({ metric })} options={METRICS} />}>
          {s.metric === "pnl" && <Legend items={[{ color: "gold", label: "损益" }, { color: "steel", label: "对冲掉现有 delta 后", dash: true }]} />}
          <LineChart label={`${cur.label}随即期的曲线`} height={280} includeZero signedFill series={[{ pts: fine.map((r): [number, number] => [r.S, r[s.metric]]), color: "gold", label: cur.label }, ...(s.metric === "pnl" ? [{ pts: fine.map((r): [number, number] => [r.S, r.hedged]), color: "steel" as const, dash: true, label: "对冲后" }] : [])]}
            xFmt={(x) => fmt(x, prec)} yFmt={(v) => fmt(v, 0)} marks={[{ x: mkt.S, label: `现价 ${fmt(mkt.S, prec)}`, color: "gold", dash: true }, ...near.filter((l) => l.p.K !== mkt.S).map((l) => ({ x: l.p.K, label: `K ${fmt(l.p.K, prec)}`, color: "steel" as const }))]} />
          <Note>竖线标出 31 天内到期的行权价;每一点都整本重新定价,各笔的 σ 不随即期变。</Note>
        </Card>
      </>}
    </div>
  );
}
