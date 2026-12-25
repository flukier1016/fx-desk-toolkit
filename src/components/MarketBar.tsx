/** 全局市场参数条:所有工具共享的 S/rd/rf/σ/T/名义 在这里统一编辑;手机上收成一行摘要,点开再改 */
import { useRef, useState } from "react";
import { useMarket } from "../state/useMarket";
import { PAIRS, TENORS, pairConv } from "../lib/conventions";
import { fmt, fmtPct } from "../lib/format";
import { Btn, SaveBtn } from "./ui";

const BOX = "rounded border border-line bg-panel2 px-1.5 py-1 text-xs text-cloud focus:border-gold";

function Num({ label, title, value, onChange, step, w = "w-20", suffix }: {
  label: string; title: string; value: number; onChange: (v: number) => void; step: string; w?: string; suffix?: string; // step:上下方向键一次改多少
}) {
  return (
    <label className="flex items-center gap-1" title={title}>
      <span className="text-[11px] text-slate2">{label}</span>
      <input type="number" inputMode="decimal" value={Number.isFinite(value) ? value : ""} step={step} aria-label={title}
        aria-invalid={!Number.isFinite(value)} onChange={(e) => onChange(parseFloat(e.target.value))} className={`${w} ${BOX} font-mono`} />
      {suffix && <span className="text-[11px] text-slate2">{suffix}</span>}
    </label>
  );
}
const pct = (x: number) => +(x * 100).toFixed(6);

export default function MarketBar() {
  const { mkt, setMkt, reset, exportJson, importJson } = useMarket();
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const conv = pairConv(mkt.pair);

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    const fixed = importJson(await f.text().catch(() => ""));
    setMsg(fixed === null ? "导入失败:不是市场参数 JSON" : fixed.length ? `已导入;${fixed.join("、")} 无效,换成默认值` : "已导入");
    window.setTimeout(() => setMsg(""), 4000);
  };

  return (
    <section aria-label="全局市场参数" className="border-b border-line bg-panel/80 px-4 py-2">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="market-fields"
        className="flex w-full items-center justify-between gap-2 text-left font-mono text-xs text-cloud md:hidden">
        <span className="min-w-0 leading-relaxed">
          <b className="text-gold">{mkt.pair}</b> {fmt(mkt.S, conv.spotPrecision)} · σ {fmtPct(mkt.sigma, 2)} · {fmt(mkt.T * 365, 0)} 天
          <br />{conv.quote} {fmtPct(mkt.rd, 2)} · {conv.base} {fmtPct(mkt.rf, 2)}
        </span>
        <span className="shrink-0 rounded border border-line px-2 py-1 font-sans text-slate2">{open ? "收起" : "修改"}</span>
      </button>
      <div id="market-fields" className={`${open ? "mt-2 flex" : "hidden"} flex-wrap items-center gap-x-3 gap-y-2 md:mt-0 md:flex`}>
        <label className="flex items-center gap-1">
          <span className="text-[11px] text-slate2">货币对</span>
          <select value={mkt.pair} onChange={(e) => setMkt({ pair: e.target.value })} className={BOX}>
            {PAIRS.map((p) => <option key={p.symbol} value={p.symbol}>{p.symbol}</option>)}
          </select>
        </label>
        <Num label="S" title={`即期:1 ${conv.base} 兑多少 ${conv.quote}`} value={mkt.S} onChange={(v) => setMkt({ S: v })} step={String(10 ** -conv.spotPrecision)} />
        <Num label={`rd ${conv.quote}`} title={`本币 ${conv.quote} 利率 %(连续复利)`} value={pct(mkt.rd)} onChange={(v) => setMkt({ rd: v / 100 })} step="0.01" w="w-16" suffix="%" />
        <Num label={`rf ${conv.base}`} title={`外币 ${conv.base} 利率 %(连续复利)`} value={pct(mkt.rf)} onChange={(v) => setMkt({ rf: v / 100 })} step="0.01" w="w-16" suffix="%" />
        <Num label="σ" title="ATM 波动率 %" value={pct(mkt.sigma)} onChange={(v) => setMkt({ sigma: v / 100 })} step="0.05" w="w-16" suffix="%" />
        <Num label="T" title="期限(年)" value={mkt.T} onChange={(v) => setMkt({ T: v })} step="0.01" suffix="年" />
        <select value="" aria-label="期限速选" onChange={(e) => { const t = TENORS.find((x) => x.label === e.target.value); if (t) setMkt({ T: +(t.days / 365).toFixed(6) }); }}
          className={BOX}>
          <option value="">期限</option>
          {TENORS.map((t) => <option key={t.label} value={t.label}>{t.label}</option>)}
        </select>
        <Num label="名义" title={`名义本金(${conv.base})`} value={mkt.notional} onChange={(v) => setMkt({ notional: v })} w="w-28" step="100000" suffix={conv.base} />
        <div className="ml-auto flex items-center gap-1.5">
          <span role="status" className="text-[11px] text-gold">{msg}</span>
          <SaveBtn name={`fx-market-${mkt.pair}`} text={exportJson} title="把市场参数存成 JSON 文件">导出</SaveBtn>
          <Btn onClick={() => fileRef.current?.click()} title="从 JSON 文件读入市场参数">导入</Btn>
          <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" aria-label="选择市场参数 JSON 文件"
            onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ""; }} />
          <Btn onClick={reset} danger title="恢复默认市场参数">重置</Btn>
        </div>
      </div>
    </section>
  );
}
