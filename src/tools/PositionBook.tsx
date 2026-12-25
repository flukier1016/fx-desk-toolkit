/** 头寸簿:本地记账,按每笔自己的货币对和到期日实时重估,汇总敞口并按到期分桶 */
import { useMemo, useRef, useState } from "react";
import { useKept, useMarket, usePairParam } from "../state/useMarket";
import { isRecord } from "../state/store";
import { useStored } from "../state/useStored";
import { BOOK_KEY, loadBook } from "../state/bookStore";
import { TEN, workday } from "../state/volterm";
import { pairConv } from "../lib/conventions";
import { isPair, marketErrors, PRICING } from "../lib/marketState";
import { optionDates, pairCal } from "../lib/calendar";
import { addDays, isWeekend, parseIso, toIso, today, weekday } from "../lib/dates";
import { bucketRisk, parseBook, totalRisk, valueBook, type Position, type Risk } from "../lib/book";
import type { CP } from "../lib/gk";
import { fmt, fmtPct, fmtSigned, plain, toTsv } from "../lib/format";
import { Btn, Card, CopyBtn, DateField, Errors, Field, Note, RemoveBtn, Row, SaveBtn, Scroll, Seg, type Tone } from "../components/ui";

const LOT = 1_000_000;
const COLS: { k: keyof Risk; label: string; unit: "base" | "quote"; hint?: string }[] = [
  { k: "pv", label: "现值", unit: "quote" }, { k: "delta", label: "Delta", unit: "base" },
  { k: "gamma", label: "Gamma", unit: "base", hint: "即期动 1%" }, { k: "vega", label: "Vega", unit: "quote", hint: "每 1% 波动率" },
  { k: "theta", label: "Theta", unit: "quote", hint: "每日历日" },
];
const STATUS: Record<string, string> = { expired: "已到期,不计入", "other-pair": "切到该货币对才估值", bad: "参数无效,不计入" };
const tone = (x: number) => (Math.abs(x) < 0.5 ? "text-cloud" : x > 0 ? "text-forest" : "text-crimson");
const wd = (d: number) => `周${"日一二三四五六"[weekday(d)]}`;
/** 合计的字号:数字越长字越小,宁可折行也不截断 */
const size = (s: string) => (s.length > 15 ? "text-sm" : s.length > 11 ? "text-base" : "text-lg");
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export default function PositionBook() {
  const { mkt, setMkt } = useMarket();
  const c = pairConv(mkt.pair), prec = c.spotPrecision;
  const now = workday(today()), cal = useMemo(() => pairCal(c.base, c.quote), [c]); // 周末按下一个工作日估值,和风险阶梯同一天

  const [boot] = useState(() => { let bad = ""; const book = loadBook(mkt, (n) => { bad = n ? `有 ${n} 笔` : "整份都"; }); return { book, bad }; });
  const [book, setBook] = useStored(BOOK_KEY, () => loadBook(mkt), boot.book);
  const [vol, setVol] = useKept<"trade" | "market">("book.vol", "trade");

  const [side, setSide] = useKept<Position["side"]>("book.side", "buy");
  const [cp, setCp] = useKept<CP>("book.cp", "call");
  const [K, setK] = usePairParam("book.K", (m) => m.S);
  const [sigmaPct, setSigmaPct] = usePairParam("book.sigma", (m) => +(m.sigma * 100).toFixed(4));
  const [notional, setNotional] = useKept("book.notional", mkt.notional);
  const [expiry, setExpiry] = useKept("book.expiry", toIso(workday(addDays(now, Math.round((mkt.T || 0.25) * 365)))));
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState(boot.bad && `本机的头寸存档${boot.bad}读不懂,没有载入;原文另存在浏览器存储的 ${BOOK_KEY}.bak`);
  const fileRef = useRef<HTMLInputElement>(null);

  const end = parseIso(expiry), formErrs: string[] = [];
  if (!(K > 0 && sigmaPct > 0 && notional > 0)) formErrs.push("行权价、波动率、名义都要为正");
  if (expiry && !Number.isFinite(end)) formErrs.push("到期日没有填完整;要跟随 T 就整个清空");
  else if (end < now) formErrs.push(`到期日不能早于估值日 ${toIso(now)}`);

  const add = () => {
    setBook((b) => [...b, { id: newId(), ts: Date.now(), pair: mkt.pair, side, cp, K, sigma: sigmaPct / 100, notional, expiry: expiry || undefined, note: note.trim() }]);
    setNote("");
  };
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    let got: Position[] = [], total = 0;
    try { const d: unknown = JSON.parse(await f.text()), list = isRecord(d) ? d.positions : d; got = parseBook(list, mkt, Date.now()); total = Array.isArray(list) ? list.length : 0; } catch { /* 按 0 笔处理 */ }
    const have = new Set(book.map((p) => p.id)), fresh = got.filter((p) => !have.has(p.id));
    setBook((b) => [...b, ...fresh]);
    setMsg(got.length === 0 ? "没有读到头寸" : `导入 ${fresh.length} 笔${got.length > fresh.length ? `,跳过已有的 ${got.length - fresh.length} 笔` : ""}${total > got.length ? `,有 ${total - got.length} 笔读不懂,没有导入` : ""}`);
  };

  const errs = marketErrors(mkt, vol === "trade" ? ["S", "rd", "rf", "T"] : PRICING), ok = errs.length === 0;
  const rows = useMemo(() => (ok ? valueBook(book, mkt, now, vol) : []), [ok, book, mkt, now, vol]);
  const sum = totalRisk(rows), buckets = bucketRisk(rows);
  const live = rows.filter((r) => r.status === "live").length, others = rows.length - live, due = rows.filter((r) => r.status === "live" && r.days === 0).length;
  const maxVega = Math.max(...buckets.map((b) => Math.abs(b.risk.vega)), 1e-9);
  const unit = (u: "base" | "quote") => (u === "base" ? c.base : c.quote);

  const tsv = () => toTsv([
    ["货币对", "方向", "类型", "行权价", "到期日", "成交σ%", "名义", ...COLS.map((x) => `${x.label}(${unit(x.unit)})`), "备注"],
    ...rows.map(({ p, risk }) => [p.pair, p.side === "buy" ? "买" : "卖", p.cp === "call" ? "Call" : "Put", plain(p.K, pairConv(p.pair).spotPrecision), p.expiry ?? "", plain(p.sigma * 100, 2), p.notional, ...COLS.map((x) => (risk ? plain(risk[x.k], 2) : "")), p.note.replace(/[\t\r\n]+/g, " ")]),
    ["合计", "", "", "", "", "", "", ...COLS.map((x) => plain(sum[x.k], 2)), ""],
  ]);
  const json = () => JSON.stringify({ exportedAt: new Date().toISOString(), market: mkt, positions: book }, null, 2);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(20rem,1fr)_2fr]">
      <Card title={`记一笔 ${mkt.pair}`}>
        <div className="grid gap-2">
          <Seg label="买卖方向" value={side} onChange={setSide} options={[{ value: "buy", label: "买入", tone: "pos" as Tone }, { value: "sell", label: "卖出", tone: "neg" as Tone }]} />
          <Seg label="期权方向" value={cp} onChange={setCp} options={[{ value: "call", label: "Call" }, { value: "put", label: "Put" }]} />
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <Field label="行权价 K" value={K} onChange={setK} step={String(10 ** -prec)} min={0} />
          <Field label="成交波动率" value={sigmaPct} onChange={setSigmaPct} step="0.1" suffix="%" min={0} />
          <Field label={`名义(${c.base})`} value={notional} onChange={setNotional} step="100000" min={0} />
          <DateField label="到期日(空 = 跟随 T)" value={expiry} onChange={setExpiry} />
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {TEN.filter((t) => ["1W", "1M", "3M", "6M", "1Y"].includes(t.label)).map((t) => <Btn key={t.label} onClick={() => setExpiry(toIso(optionDates(now, t, cal).expiry))}>{t.label}</Btn>)}
        </div>
        <label className="mt-3 block">
          <span className="mb-1 block text-xs text-slate2">备注</span>
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)} maxLength={80} className="w-full rounded-md border border-line bg-panel2 px-2 py-1.5 text-sm text-cloud focus:border-gold" />
        </label>
        <Errors items={formErrs} />
        {isWeekend(end) && <Note>{expiry} 是{wd(end)},期权不在周末到期。</Note>}
        <button type="button" onClick={add} disabled={formErrs.length > 0}
          className="mt-3 w-full rounded-md border border-gold bg-gold/15 px-3 py-2 text-sm font-bold text-gold enabled:hover:bg-gold enabled:hover:text-ink disabled:cursor-not-allowed disabled:opacity-40">记入头寸簿</button>
        <Note>只存在这台浏览器里,用来练习和核对,不是持仓系统。</Note>
      </Card>

      <div className="grid min-w-0 content-start gap-4">
        <Card title={`${mkt.pair} 合计(${live} 笔)`} actions={<Seg label="重估波动率" value={vol} onChange={setVol} options={[{ value: "trade", label: "按成交 σ" }, { value: "market", label: `按当前 σ ${fmtPct(mkt.sigma, 1)}` }]} />}>
          <Errors items={errs} />
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-5">
            {COLS.map((x) => { const v = fmt(sum[x.k], 0); return (
              <div key={x.k} className="min-w-0 rounded-lg border border-line bg-panel2/60 p-3">
                <div className="text-[11px] text-slate2">{x.label} {unit(x.unit)}{x.hint && <span className="text-mute"> · {x.hint}</span>}</div>
                <div className={`mt-1 break-all font-mono font-bold ${size(v)} ${tone(sum[x.k])}`}>{v}</div>
              </div>
            ); })}
          </div>
          <div className="mt-3">
            <Row k="对冲即期" tone="gold" v={live === 0 ? "—" : Math.abs(sum.delta) < 1 ? "已是 delta 中性" : `${sum.delta > 0 ? "卖出" : "买入"} ${fmt(Math.abs(sum.delta), 0)} ${c.base}(${fmt(Math.abs(sum.delta) / LOT, 2)} 手)`} />
            <Row k="Vanna" hint={`波动率动 1%,delta 变(${c.base})`} v={fmt(sum.vanna, 0)} />
          </div>
          <Note>估值日 {toIso(now)}({wd(now)})。{due > 0 && `今天到期的 ${due} 笔按到期算,只剩内在价值,gamma、vega、theta 都记 0。`}{others > 0 && `另有 ${others} 笔没有计入合计,原因见下方明细。`}</Note>
        </Card>

        <Card title="按到期分桶">
          <Scroll label="到期分桶">
            <table aria-label="到期分桶" className="w-full min-w-[34rem] text-right font-mono text-xs">
              <thead><tr className="border-b border-line text-slate2">
                <th scope="col" className="py-1.5 text-left font-normal">剩余期限</th><th scope="col" className="font-normal">笔数</th>
                {COLS.slice(1).map((x) => <th key={x.k} scope="col" className="pl-3 font-normal">{x.label}</th>)}
                <th scope="col" className="w-32 pl-3 text-left font-normal">Vega 分布</th>
              </tr></thead>
              <tbody>
                {buckets.map((b) => (
                  <tr key={b.label} className={`border-b border-line/40 last:border-0 ${b.n ? "" : "text-mute"}`}>
                    <th scope="row" className="py-1.5 text-left font-sans font-normal">{b.label}</th><td>{b.n || "—"}</td>
                    {COLS.slice(1).map((x) => <td key={x.k} className={`pl-3 ${b.n ? tone(b.risk[x.k]) : ""}`}>{b.n ? fmt(b.risk[x.k], 0) : "—"}</td>)}
                    <td className="pl-3"><span className="relative block h-3" aria-hidden="true">
                      <span className="absolute inset-y-0 left-1/2 border-l border-slate2/60" />
                      <span className="absolute inset-y-0 rounded-sm" style={{ background: `var(--color-${b.risk.vega >= 0 ? "forest" : "crimson"})`, width: `${(Math.abs(b.risk.vega) / maxVega) * 50}%`, [b.risk.vega >= 0 ? "left" : "right"]: "50%" }} />
                    </span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
          <Note>各期限共用顶部的利率和波动率,没有期限结构;短端 gamma 集中、长端 vega 集中时要分开对冲。</Note>
        </Card>
      </div>

      <Card title={`明细(${book.length} 笔)`} className="lg:col-span-2" actions={<>
        <CopyBtn text={tsv} disabled={!book.length || !ok}>复制到 Excel</CopyBtn>
        <SaveBtn name="fx-book" text={json} disabled={!book.length}>导出 JSON</SaveBtn>
        <Btn onClick={() => fileRef.current?.click()}>导入 JSON</Btn>
        <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" aria-label="选择头寸簿 JSON 文件" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ""; }} />
        <Btn danger disabled={!book.length} onClick={() => { if (window.confirm(`清空全部 ${book.length} 笔头寸?清空后无法恢复。`)) setBook([]); }}>清空</Btn>
      </>}>
        <p role="status" className="text-xs text-gold">{msg}</p>
        {book.length === 0 ? <p className="py-8 text-center text-xs text-slate2">还没有头寸,在上面记一笔就会出现在这里。</p> : (
          <Scroll label="头寸明细">
            <table aria-label="头寸明细" className="w-full min-w-[60rem] text-right font-mono text-xs">
              <thead><tr className="border-b border-line text-slate2">
                {["货币对", "方向", "类型"].map((h) => <th key={h} scope="col" className="py-2 pr-3 text-left font-normal">{h}</th>)}
                {["行权价", "到期日", "成交 σ", "名义", ...COLS.map((x) => x.label)].map((h) => <th key={h} scope="col" className="pl-3 font-normal">{h}</th>)}
                <th scope="col" className="pl-4 text-left font-normal">备注</th><th><span className="sr-only">操作</span></th>
              </tr></thead>
              <tbody>
                {(ok ? rows : book.map((p) => ({ p, status: "bad" as const, days: NaN, risk: null }))).map(({ p, status, days, risk }) => (
                  <tr key={p.id} className={`border-b border-line/40 last:border-0 ${risk ? "" : "text-mute"}`}>
                    <td className="py-1.5 pr-3 text-left">{p.pair === mkt.pair || !isPair(p.pair) ? p.pair : <button type="button" className="underline decoration-dotted underline-offset-4" onClick={() => setMkt({ pair: p.pair })} title={`切换到 ${p.pair}`}>{p.pair}</button>}</td>
                    <td className={`pr-3 text-left font-sans ${risk ? (p.side === "buy" ? "text-forest" : "text-crimson") : ""}`}>{p.side === "buy" ? "买" : "卖"}</td>
                    <td className="pr-3 text-left">{p.cp === "call" ? "Call" : "Put"}</td>
                    <td className="pl-3">{fmt(p.K, pairConv(p.pair).spotPrecision)}</td>
                    <td className="pl-3">{p.expiry ?? "跟随 T"}{status === "live" && <span className="text-mute"> ({days === 0 ? "今天到期" : `${fmt(days, 0)}天`})</span>}</td>
                    <td className="pl-3">{fmtPct(p.sigma, 2)}</td><td className="pl-3">{fmt(p.notional, 0)}</td>
                    {risk ? COLS.map((x) => <td key={x.k} className={`pl-3 ${tone(risk[x.k])}`}>{x.k === "pv" ? fmtSigned(risk.pv) : fmt(risk[x.k], 0)}</td>)
                      : <td colSpan={COLS.length} className="pl-3 font-sans">{status === "other-pair" && !isPair(p.pair) ? "本工具没有这个货币对,不计入" : STATUS[status]}</td>}
                    <td className="max-w-40 truncate pl-4 text-left font-sans text-slate2" title={p.note}>{p.note}</td>
                    <td className="pl-2"><RemoveBtn label={`删除 ${p.side === "buy" ? "买" : "卖"} ${p.cp === "call" ? "Call" : "Put"} ${plain(p.K, pairConv(p.pair).spotPrecision)}`} onClick={() => setBook((b) => b.filter((x) => x.id !== p.id))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        )}
      </Card>
    </div>
  );
}
