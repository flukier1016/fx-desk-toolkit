/** 当日小结:填五栏,自动排成可直接发送的文本;草稿存在本机 */
import { useState } from "react";
import { Btn, Card, CopyBtn, DateField, Errors, Note } from "../components/ui";
import { useMarket } from "../state/useMarket";
import { useOtherTab } from "../state/useStored";
import { isRecord, load, save } from "../state/store";
import { pairConv } from "../lib/conventions";
import { parseIso, toIso, today } from "../lib/dates";
import { fmt } from "../lib/format";

const KEY = "eod-draft";
const SECTIONS = [
  { k: "done", label: "今日完成", hint: "例:跟早盘 USDCNY 中间价点评;整理掉期点数据表" },
  { k: "observe", label: "盘面观察", hint: "例:中间价比模型强 xx pips,午后掉期点走阔,原因是…" },
  { k: "output", label: "产出", hint: "例:更新远期点监控表;波动率曲面快照脚本 v0.2" },
  { k: "plan", label: "明日计划", hint: "例:盯早盘中间价;补 CNH 掉期曲线历史数据" },
  { k: "ask", label: "请教", hint: "例:境内外掉期点倒挂时,平价套利的上限怎么估?" },
] as const;
type Key = (typeof SECTIONS)[number]["k"];
type Draft = { date: string } & Record<Key, string>;

const empty = (): Draft => ({ date: toIso(today()), done: "", observe: "", output: "", plan: "", ask: "" });
const parse = (r: unknown): Draft | null => {
  if (!isRecord(r)) return null;
  const d = empty();
  for (const k of Object.keys(d) as (keyof Draft)[]) if (typeof r[k] === "string") d[k] = r[k] as string;
  return Number.isFinite(parseIso(d.date)) ? d : { ...d, date: toIso(today()) };
};

export default function EODSummary() {
  const { mkt } = useMarket();
  const read = () => load(KEY, parse, empty()), [draft, setDraft] = useState<Draft>(read);
  useOtherTab(KEY, () => setDraft(read()));
  const update = (d: Draft) => { setDraft(d); save(KEY, d); };

  const filled = SECTIONS.filter((s) => draft[s.k].trim()), dated = Number.isFinite(parseIso(draft.date));
  const text = [
    `【当日小结·${dated ? draft.date.slice(5).replace("-", "/") : "日期没填"}】(${mkt.pair} ${fmt(mkt.S, pairConv(mkt.pair).spotPrecision)})`,
    ...filled.map((s) => `■ ${s.label}:${draft[s.k].trim()}`),
  ].join("\n");

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="填写">
        <div className="grid gap-3">
          <DateField label="日期" value={draft.date} onChange={(date) => update({ ...draft, date })} />
          <Errors items={dated ? [] : ["日期没有填完整,填好才能复制"]} />
          {SECTIONS.map((s) => (
            <label key={s.k} className="block">
              <span className="mb-1 block text-xs text-slate2">{s.label}</span>
              <textarea value={draft[s.k]} rows={3} placeholder={s.hint} onChange={(e) => update({ ...draft, [s.k]: e.target.value })}
                className="w-full resize-y rounded-md border border-line bg-panel2 px-2 py-1.5 text-sm leading-relaxed text-cloud placeholder:text-mute focus:border-gold" />
            </label>
          ))}
        </div>
      </Card>

      <Card title={`预览(${text.length} 字)`} className="self-start" actions={<>
        <CopyBtn text={() => text} disabled={!filled.length || !dated}>复制</CopyBtn>
        <Btn danger disabled={!filled.length} onClick={() => { if (window.confirm("清空今天的草稿?清空后无法恢复。")) update(empty()); }}>清空</Btn>
      </>}>
        <pre className="min-h-64 whitespace-pre-wrap break-words rounded-md border border-line bg-panel2 p-3 font-sans text-sm leading-relaxed text-cloud">{text}</pre>
        <Note>空着的栏目不会出现在正文里;草稿自动存在本机,关掉页面也还在。</Note>
      </Card>
    </div>
  );
}
