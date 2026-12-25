/** 共享 UI 原子:所有工具页统一使用,保证观感一致。数字格式在 lib/format.ts */
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { copyText, saveFile } from "./clipboard";
import { toIso, today } from "../lib/dates";

export type Tone = "pos" | "neg" | "gold";
const TONE: Record<Tone, string> = { pos: "text-forest", neg: "text-crimson", gold: "text-gold" };
const INPUT = "w-full rounded-md border border-line bg-panel2 px-2 py-1.5 text-sm text-cloud focus:border-gold";

export function Card({ title, actions, children, className = "" }: {
  title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section className={`min-w-0 rounded-xl border border-line bg-panel p-4 ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold tracking-wide text-gold">{title}</h2>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Field({ label, value, onChange, step, suffix, min, max, placeholder }: {
  label: ReactNode; value: number; onChange: (v: number) => void;
  step: string; // 上下方向键一次改多少
  suffix?: ReactNode; min?: number; max?: number;
  placeholder?: string; // 给了占位文字表示可以留空
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs text-slate2">{label}</span>
      <span className="flex items-center gap-1">
        <input
          type="number" inputMode="decimal" value={Number.isFinite(value) ? value : ""} step={step} min={min} max={max} placeholder={placeholder}
          onChange={(e) => onChange(parseFloat(e.target.value))} aria-invalid={!Number.isFinite(value) && !placeholder}
          className={`${INPUT} min-w-0 font-mono placeholder:text-mute`}
        />
        {suffix && <span className="shrink-0 text-xs text-slate2">{suffix}</span>}
      </span>
    </label>
  );
}

/** 日期只填了一半时浏览器给的也是空串,和真的清空分不开;改用这个值,parseIso 读它得 NaN,各页都当没填对 */
const HALF = "?";
export function DateField({ label, value, onChange }: { label: ReactNode; value: string; onChange: (v: string) => void }) {
  const fresh = useRef(true);
  useEffect(() => { if (fresh.current && value === HALF) onChange(""); fresh.current = false; }, [value, onChange]); // 切走再回来:填了一半的内容浏览器没留,框是空的,就按空的算
  const read = (e: { currentTarget: HTMLInputElement }) => { const el = e.currentTarget, v = el.validity.badInput ? HALF : el.value; if (v !== value) onChange(v); };
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs text-slate2">{label}</span>
      <input type="date" value={value === HALF ? "" : value} onChange={read} onBlur={read} onKeyUp={read} aria-invalid={value === HALF} className={`${INPUT} font-mono`} />
    </label>
  );
}

export function Select<T extends string>({ label, value, onChange, options }: {
  label: ReactNode; value: T; onChange: (v: T) => void; options: { value: T; label: string }[];
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs text-slate2">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)} className={INPUT}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

/** 分段开关:2 到 5 个互斥选项,当前项用 aria-pressed 告诉读屏软件 */
export function Seg<T extends string>({ label, value, onChange, options, className = "" }: {
  label: string; value: T; onChange: (v: T) => void;
  options: { value: T; label: string; tone?: Tone }[]; className?: string;
}) {
  const on: Record<Tone, string> = {
    gold: "border-gold bg-gold/15 text-gold", pos: "border-forest bg-forest/15 text-forest", neg: "border-crimson bg-crimson/15 text-crimson",
  };
  return (
    <div role="group" aria-label={label} className={`flex flex-wrap gap-2 ${className}`}>
      {options.map((o) => (
        <button
          key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}
          className={`flex-1 whitespace-nowrap rounded-md border px-3 py-1.5 text-sm font-semibold transition-colors ${
            value === o.value ? on[o.tone ?? "gold"] : "border-line bg-panel2 text-slate2 hover:text-cloud"
          }`}
        >{o.label}</button>
      ))}
    </div>
  );
}

export function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-xs text-slate2">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 shrink-0 accent-gold" />
      <span>{children}</span>
    </label>
  );
}

export function Btn({ onClick, disabled, title, danger, children }: {
  onClick: () => void; disabled?: boolean; title?: string; danger?: boolean; children: ReactNode;
}) {
  return (
    <button
      type="button" onClick={onClick} disabled={disabled} title={title}
      className={`rounded-md border border-line bg-panel2 px-2.5 py-1 text-xs text-slate2 transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        danger ? "enabled:hover:border-crimson enabled:hover:text-crimson" : "enabled:hover:border-gold enabled:hover:text-gold"
      }`}
    >{children}</button>
  );
}

/** 按下后短暂显示结果的按钮(复制、写回…);action 返回 false 表示失败 */
export function FlashBtn({ action, done = "✓ 已完成", failed = "未成功", disabled, title, children }: {
  action: () => boolean | void | Promise<boolean>; done?: string; failed?: string; disabled?: boolean; title?: string; children: ReactNode;
}) {
  const [state, setState] = useState<"idle" | "ok" | "bad">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const run = async () => {
    const ok = (await action()) !== false;
    setState(ok ? "ok" : "bad");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 1800);
  };
  return <Btn onClick={run} disabled={disabled} title={title}><span aria-live="polite">{state === "ok" ? done : state === "bad" ? failed : children}</span></Btn>;
}

export const CopyBtn = ({ text, disabled, children }: { text: () => string; disabled?: boolean; children: ReactNode }) =>
  <FlashBtn action={() => copyText(text())} done="✓ 已复制" failed="复制失败" disabled={disabled}>{children}</FlashBtn>;
/** 存成 JSON 文件,和“导入”认的是同一种文件;文件名带上日期 */
export const SaveBtn = ({ name, text, disabled, title, children }: { name: string; text: () => string; disabled?: boolean; title?: string; children: ReactNode }) =>
  <FlashBtn action={() => saveFile(`${name}-${toIso(today())}.json`, text())} done="✓ 已存成文件" disabled={disabled} title={title}>{children}</FlashBtn>;

export function Row({ k, v, hint, tone }: { k: ReactNode; v: ReactNode; hint?: ReactNode; tone?: Tone }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line/50 py-1.5 last:border-0">
      <span className="min-w-0 text-xs text-slate2">{k}{hint && <span className="ml-1.5 text-mute">{hint}</span>}</span>
      <span className={`max-w-[65%] shrink-0 text-right font-mono text-sm font-semibold ${tone ? TONE[tone] : "text-cloud"}`}>{v}</span>
    </div>
  );
}

/** 删除一行。删完把焦点交给原位置的下一个删除按钮,一行不剩时交给同一张卡片里还在的控件;否则键盘和读屏的使用者会找不到自己在哪 */
export function RemoveBtn({ label, onClick }: { label: string; onClick: () => void }) {
  const click = (e: MouseEvent<HTMLButtonElement>) => {
    const card = e.currentTarget.closest("section"), all = () => [...(card?.querySelectorAll<HTMLElement>("[data-remove]") ?? [])];
    const at = all().indexOf(e.currentTarget);
    onClick();
    requestAnimationFrame(() => {
      const left = all();
      (left[Math.min(at, left.length - 1)] ?? card?.querySelector<HTMLElement>("button:enabled, input, select") ?? document.querySelector<HTMLElement>("main input, main button"))?.focus();
    });
  };
  return (
    <button type="button" data-remove aria-label={label} title={label} onClick={click}
      className="rounded-md border border-line bg-panel2 px-2.5 py-1 text-xs text-slate2 transition-colors hover:border-crimson hover:text-crimson">删除</button>
  );
}

/** 放不下就自己横向滚动的表格外框,键盘也能滚。relative 不能省:只给读屏软件看的文字是绝对定位的,没有它会撑宽整个页面 */
export const Scroll = ({ label, children }: { label: string; children: ReactNode }) =>
  <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label={`${label},可横向滚动`}>{children}</div>;

/** 数字表:第一列左对齐,其余右对齐 */
export function Table({ label, head, rows, className = "min-w-[34rem]" }: {
  label: string; head: ReactNode[]; rows: { key: string; cells: ReactNode[]; strong?: boolean }[]; className?: string;
}) {
  const align = (i: number) => (i ? "pl-3" : "whitespace-nowrap text-left");
  return (
    <Scroll label={label}>
      <table aria-label={label} className={`w-full text-right font-mono text-xs ${className}`}>
        <thead><tr className="border-b border-line text-slate2">{head.map((h, i) => <th key={i} scope="col" className={`py-1.5 font-normal ${align(i)}`}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={`border-b border-line/50 last:border-0 ${r.strong ? "text-gold" : "text-cloud"}`}>
              {r.cells.map((c, i) => (i ? <td key={i} className={`py-1.5 ${align(i)}`}>{c}</td> : <th key={i} scope="row" className={`py-1.5 font-semibold ${align(i)}`}>{c}</th>))}
            </tr>
          ))}
        </tbody>
      </table>
    </Scroll>
  );
}
/** 表格里的小数字输入框 */
export function CellInput({ label, value, placeholder, onChange, step, width = "w-24" }: { label: string; value: number; placeholder?: string; onChange: (v: number) => void; step: string; width?: string }) {
  return <input type="number" inputMode="decimal" step={step} aria-label={label} value={Number.isFinite(value) ? value : ""} placeholder={placeholder}
    onChange={(e) => onChange(parseFloat(e.target.value))} className={`${width} rounded border border-line bg-panel2 px-1.5 py-1 text-right font-mono text-xs text-cloud placeholder:text-slate2 focus:border-gold`} />;
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="mt-3 text-xs leading-relaxed text-slate2">{children}</p>;
}

/** 微笑推不出来、或只是近似时的提示;正常时不显示 */
export function SmileNote({ smile }: { smile: { exact: boolean } | null }) {
  if (smile?.exact) return null;
  return <Note><b className="text-crimson">{smile ? "微笑页的 RR/BF 超出 SABR 能表达的形状,这里的价格只是近似。" : "微笑页的 RR/BF 推不出正常的微笑,这里只用 ATM 波动率。"}</b></Note>;
}

/** 计入微笑的障碍、触碰价什么时候只能当参考 */
export function VvNote({ vv, capped, of = "" }: { vv?: { carry: number; wide: boolean; steep: boolean } | null; capped?: boolean; of?: string }) {
  return (
    <>
      {capped && <Note><b className="text-crimson">微笑修正越过了无套利边界,价格停在边界上,只作参考。</b></Note>}
      {vv?.wide && <Note><b className="text-crimson">利差比波动率大得多(远期离现价 {Math.abs(vv.carry).toFixed(1)} 个标准差),{of}微笑修正误差大,只作参考。</b></Note>}
      {vv?.steep && <Note><b className="text-crimson">微笑相对 ATM 波动率太陡,{of}微笑修正误差大,只作参考。</b></Note>}
    </>
  );
}

export function Errors({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <ul role="alert" className="mt-3 rounded-md border border-crimson/60 bg-crimson/10 p-2.5 text-xs leading-relaxed text-crimson">
      {items.map((e) => <li key={e}>{e}</li>)}
    </ul>
  );
}
