/** 引擎自检面板:逐条列出在本机浏览器里实时算出的不变量结果。用原生 dialog,Esc 关闭、焦点不外逃由浏览器负责 */
import { useEffect, useRef } from "react";
import type { CheckResult } from "../lib/selftest";
import { Btn } from "./ui";

export default function SelfTestPanel({ results, rerun, onClose }: { results: CheckResult[]; rerun: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); }, []);
  const failed = results.filter((r) => !r.pass).length;
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }} aria-labelledby="selftest-title"
      className="m-auto max-h-[85vh] w-[min(34rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-line bg-panel p-0 text-cloud backdrop:bg-black/60">
      <div className="p-5">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h2 id="selftest-title" className="text-sm font-bold text-gold">引擎自检 Engine Self-Test</h2>
            <p className="mt-0.5 text-xs text-slate2">和测试同源的不变量,刚刚在这台浏览器上算过一遍。</p>
          </div>
          <div className="flex shrink-0 gap-2"><Btn onClick={rerun}>再跑一次</Btn><Btn onClick={() => ref.current?.close()}>关闭</Btn></div>
        </div>
        <p role="status" className={`mb-2 rounded-md px-3 py-2 text-sm font-bold ${failed ? "bg-crimson/15 text-crimson" : "bg-forest/15 text-forest"}`}>
          {failed ? `✗ ${failed} 项未过,请勿使用计算结果` : `✓ 全部通过 ${results.length}/${results.length}`}
        </p>
        <ul>
          {results.map((r) => (
            <li key={r.name} className="flex items-baseline justify-between gap-3 border-b border-line/40 py-1 text-xs">
              <span className={r.pass ? "" : "text-crimson"}>{r.pass ? "✓" : "✗"} {r.name}</span>
              <span className="shrink-0 font-mono text-[11px] text-slate2">{r.detail}</span>
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
}
