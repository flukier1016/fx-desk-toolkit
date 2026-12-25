import { useEffect, useMemo, useState } from "react";
import { MarketProvider } from "./state/market";
import { loadText, saveText } from "./state/store";
import { ToolBoundary } from "./components/ToolBoundary";
import { runSelfTests } from "./lib/selftest";
import MarketBar from "./components/MarketBar";
import SelfTestPanel from "./components/SelfTestPanel";
import GKPricer from "./tools/GKPricer";
import DeltaStrike from "./tools/DeltaStrike";
import DigitalTouch from "./tools/DigitalTouch";
import BarrierPricer from "./tools/BarrierPricer";
import StrategyBuilder from "./tools/StrategyBuilder";
import Structures from "./tools/Structures";
import SmileBuilder from "./tools/SmileBuilder";
import VolTerm from "./tools/VolTerm";
import CipCalc from "./tools/CipCalc";
import ValueDates from "./tools/ValueDates";
import NdfCalc from "./tools/NdfCalc";
import CrossRates from "./tools/CrossRates";
import FXClock from "./tools/FXClock";
import RiskLadder from "./tools/RiskLadder";
import ScenarioLadder from "./tools/ScenarioLadder";
import PnLAttrib from "./tools/PnLAttrib";
import PositionBook from "./tools/PositionBook";
import Flashcards from "./tools/Flashcards";
import EODSummary from "./tools/EODSummary";

// 直接引入,不用 lazy:产物本来就是单个文件,懒加载省不了下载,反而每次首开都闪一下占位
const tools = [
  { id: "gk", name: "GK 定价器", en: "Pricer & Greeks", grp: "定价", C: GKPricer },
  { id: "delta", name: "Delta⇄行权价", en: "Delta ⇄ Strike", grp: "定价", C: DeltaStrike },
  { id: "digital", name: "数字·触碰", en: "Digital & Touch", grp: "定价", C: DigitalTouch },
  { id: "barrier", name: "障碍期权", en: "Barrier + BGK", grp: "定价", C: BarrierPricer },
  { id: "strategy", name: "组合策略", en: "Strategy Builder", grp: "定价", C: StrategyBuilder },
  { id: "structures", name: "客户结构", en: "Client Structures", grp: "定价", C: Structures },
  { id: "smile", name: "微笑曲线", en: "ATM·RR·BF → Smile", grp: "市场", C: SmileBuilder },
  { id: "volterm", name: "期限结构", en: "Vol Term Structure", grp: "市场", C: VolTerm },
  { id: "cip", name: "掉期点·CIP", en: "Swap Points", grp: "市场", C: CipCalc },
  { id: "dates", name: "起息日", en: "Value Dates & Broken Dates", grp: "市场", C: ValueDates },
  { id: "ndf", name: "NDF", en: "Non-Deliverable Forward", grp: "市场", C: NdfCalc },
  { id: "cross", name: "交叉汇率", en: "Cross Rates", grp: "市场", C: CrossRates },
  { id: "clock", name: "外汇时钟", en: "FX Clock", grp: "市场", C: FXClock },
  { id: "ladder", name: "情景矩阵", en: "Scenario Ladder", grp: "风险", C: ScenarioLadder },
  { id: "risk", name: "风险阶梯", en: "Vega & Gamma Ladder", grp: "风险", C: RiskLadder },
  { id: "pnl", name: "PnL 归因", en: "Attribution", grp: "风险", C: PnLAttrib },
  { id: "book", name: "头寸簿", en: "Position Book", grp: "风险", C: PositionBook },
  { id: "quiz", name: "考前速练", en: "Flashcards", grp: "日常", C: Flashcards },
  { id: "summary", name: "当日小结", en: "EOD Summary", grp: "日常", C: EODSummary },
] as const;

type ToolId = (typeof tools)[number]["id"];
const groups = ["定价", "市场", "风险", "日常"] as const;
const fromHash = (): ToolId | undefined => tools.find((t) => `#${t.id}` === window.location.hash)?.id;

type Theme = "dark" | "light";
const systemLight = window.matchMedia("(prefers-color-scheme: light)");

/** 主题:没手动选过就跟随系统,选过就记住 */
function useTheme(): [Theme, (t: Theme) => void] {
  const [picked, setPicked] = useState<Theme | null>(() => { const t = loadText("fx-theme"); return t === "dark" || t === "light" ? t : null; });
  const [sys, setSys] = useState<Theme>(systemLight.matches ? "light" : "dark");
  useEffect(() => {
    const f = () => setSys(systemLight.matches ? "light" : "dark");
    systemLight.addEventListener("change", f);
    return () => systemLight.removeEventListener("change", f);
  }, []);
  const theme = picked ?? sys;
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  return [theme, (t) => { setPicked(t); saveText("fx-theme", t); }];
}

export default function App() {
  // 网址里的 #工具名 优先(可以收藏、可以从别处直接点进某一页),其次是上次停留的工具
  const [cur, setCur] = useState<ToolId>(() => fromHash() ?? tools.find((t) => t.id === loadText("fx-cur-tool"))?.id ?? "gk");
  const [theme, setTheme] = useTheme();
  const [showTest, setShowTest] = useState(false);
  const [round, setRound] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const results = useMemo(() => runSelfTests(), [round]);
  const failed = results.filter((r) => !r.pass).length;
  const active = tools.find((t) => t.id === cur) ?? tools[0];

  useEffect(() => {
    saveText("fx-cur-tool", cur);
    if (fromHash() !== cur) try { history.replaceState(null, "", `#${cur}`); } catch { /* 有的浏览器不许本地文件改网址 */ }
  }, [cur]);
  useEffect(() => {
    const h = () => { const id = fromHash(); if (id) setCur(id); };
    window.addEventListener("hashchange", h);
    return () => window.removeEventListener("hashchange", h);
  }, []);
  useEffect(() => { // 光标停在数字框里时,浏览器拿滚轮改数;先让它失去焦点,滚轮就只滚页面
    const h = ({ target: el }: WheelEvent) => { if (el instanceof HTMLInputElement && el.type === "number" && el === document.activeElement) el.blur(); };
    document.addEventListener("wheel", h, { capture: true, passive: true });
    return () => document.removeEventListener("wheel", h, { capture: true });
  }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
      // 输入框里 Alt+方向键是按词移动光标,不抢;勾选框没有光标,照常切换
      if (e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && !["checkbox", "radio"].includes(e.target.type))) return;
      e.preventDefault(); // Windows 浏览器里 Alt+← 是“后退”,不拦会离开页面
      const i = tools.findIndex((t) => t.id === cur), step = e.key === "ArrowRight" ? 1 : -1;
      setCur(tools[(i + step + tools.length) % tools.length].id);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [cur]);

  return (
    <MarketProvider>
      <div className="flex h-full flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-line bg-panel px-4 py-2">
          <div className="min-w-0 truncate">
            <span className="text-base font-bold text-gold">FX 交易台工具箱</span>
            <span className="ml-2 hidden text-xs text-slate2 md:inline">纯本地计算,数据不出浏览器</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={() => setShowTest(true)} data-selftest={failed ? "fail" : "pass"}
              className={`rounded border px-2 py-1 text-xs ${failed ? "border-crimson bg-crimson/15 font-bold text-crimson" : "border-forest/50 text-forest hover:bg-forest/10"}`}>
              {failed ? `✗ 自检 ${failed} 项未过` : <>✓ <span className="hidden sm:inline">引擎</span>自检 {results.length}/{results.length}</>}
            </button>
            <div role="group" aria-label="主题" className="flex overflow-hidden rounded border border-line text-xs">
              {([["light", "日间"], ["dark", "夜间"]] as const).map(([t, label]) => (
                <button key={t} type="button" aria-pressed={theme === t} onClick={() => setTheme(t)}
                  className={`px-2 py-1 ${theme === t ? "bg-gold/15 font-semibold text-gold" : "text-slate2 hover:text-cloud"}`}>{label}</button>
              ))}
            </div>
          </div>
        </header>
        <MarketBar />
        <div className="flex min-h-0 flex-1">
          <nav aria-label="工具" className="hidden w-44 shrink-0 overflow-y-auto border-r border-line bg-panel/60 p-2 lg:block">
            {groups.map((g) => (
              <div key={g} className="mb-2">
                <div className="px-2.5 py-1 text-[11px] text-mute">{g}</div>
                {tools.filter((t) => t.grp === g).map((t) => (
                  <button key={t.id} type="button" data-tool={t.id} aria-current={cur === t.id ? "page" : undefined} onClick={() => setCur(t.id)}
                    className={`block w-full rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors ${
                      cur === t.id ? "bg-gold font-semibold text-ink" : "text-slate2 hover:bg-panel2 hover:text-cloud"
                    }`}>{t.name}</button>
                ))}
              </div>
            ))}
          </nav>
          <main data-active={active.id} className="min-w-0 flex-1 overflow-y-auto">
            <div className="mx-auto max-w-6xl p-4 2xl:max-w-7xl">
              <div className="mb-3 flex items-center justify-between gap-3">
                <select aria-label="选择工具" value={cur} onChange={(e) => setCur(e.target.value as ToolId)} data-tool-select
                  className="w-full rounded-md border border-line bg-panel2 px-2 py-1.5 text-sm font-semibold text-gold lg:hidden">
                  {groups.map((g) => (
                    <optgroup key={g} label={g}>{tools.filter((t) => t.grp === g).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>
                  ))}
                </select>
                {/* 窄屏上由下拉框显示当前工具,标题留给读屏软件 */}
                <h1 aria-live="polite" className="sr-only text-sm font-semibold text-cloud lg:not-sr-only">{active.name} <span className="font-normal text-mute">{active.en}</span></h1>
                <span className="hidden shrink-0 text-xs text-mute lg:inline">Alt + ← / → 切换工具</span>
              </div>
              <div data-tool-body><ToolBoundary key={active.id}><active.C /></ToolBoundary></div>
              <footer className="mt-8 border-t border-line pt-3 text-center text-[11px] text-mute">教育与自查用途,结果非投资建议,以交易台系统为准。</footer>
            </div>
          </main>
        </div>
        {showTest && <SelfTestPanel results={results} rerun={() => setRound(round + 1)} onClose={() => setShowTest(false)} />}
      </div>
    </MarketProvider>
  );
}
