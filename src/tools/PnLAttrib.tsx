/** 损益归因:把一天的损益拆到 delta、gamma、vega、vanna、volga、theta、carry,期权模式再和全重估比残差 */
import { useMemo } from "react";
import { gk, vanna, volga, type CP, type GKInputs } from "../lib/gk";
import { pnlAttribution, type PnLBreakdown } from "../lib/pnl";
import { useKept, useMarket, usePairParam } from "../state/useMarket";
import { pairConv } from "../lib/conventions";
import { marketErrors } from "../lib/marketState";
import { fmt, fmtPct, fmtSigned, plain, toTsv } from "../lib/format";
import { Btn, Card, CopyBtn, Errors, Field, Note, Row, Seg } from "../components/ui";
import { ink, type Color } from "../components/ink";

type Mode = "option" | "manual";
interface Step { label: string; hint?: string; value: number; from: number; to: number; sum?: boolean; color: Color }

function steps(b: PnLBreakdown, mode: Mode): Step[] {
  const flow: [string, string, number][] = [["Delta", "Δ·dS", b.delta], ["Gamma", "½Γ·dS²", b.gamma], ["Vega", "vega·dσ", b.vega]];
  if (mode === "option") flow.push(["Vanna", "dS·dσ 交叉项", b.vanna], ["Volga", "½·dσ² 项", b.volga]);
  flow.push(["Theta", "θ·天数", b.theta]);
  if (mode === "manual") flow.push(["Carry", "carry·天数", b.carry]);
  let cum = 0;
  const out: Step[] = flow.map(([label, hint, value]) => { const from = cum; cum += value; return { label, hint, value, from, to: cum, color: value >= 0 ? "forest" : "crimson" }; });
  out.push({ label: "解释部分", value: b.explained, from: 0, to: b.explained, sum: true, color: "steel" });
  if (b.total !== undefined && b.residual !== undefined) {
    out.push({ label: "残差", hint: "高阶项", value: b.residual, from: b.explained, to: b.total, color: "plum" });
    out.push({ label: "实际损益", hint: "全重估", value: b.total, from: 0, to: b.total, sum: true, color: "gold" });
  }
  return out;
}

type ManualGreeks = { delta: number; gamma: number; vegaPct: number; thetaDay: number; carryDay: number };
const atmGreeks = ({ S, rd, rf, sigma, T }: GKInputs | Omit<GKInputs, "K">): ManualGreeks => {
  const o = gk("call", { S, K: S, rd, rf, sigma, T }), r = (x: number) => +x.toPrecision(4);
  return { delta: r(o.deltaSpot), gamma: r(o.gamma), vegaPct: r(o.vegaPct), thetaDay: r(o.thetaDay), carryDay: 0 };
};

export default function PnLAttrib() {
  const { mkt } = useMarket();
  const { S, rd, rf, sigma, T, notional } = mkt;
  const c = pairConv(mkt.pair), prec = c.spotPrecision;

  const [mode, setMode] = useKept<Mode>("pnl.mode", "option");
  const [cp, setCp] = useKept<CP>("pnl.cp", "call");
  const [K, setK] = usePairParam("pnl.K", (m) => m.S);
  // 手填的希腊字母:没改过就用当前市场的平值看涨当起点,改过的按货币对各记一份
  const [edits, setEdits] = useKept<Record<string, ManualGreeks>>("pnl.greeks", {});
  const g = edits[mkt.pair] ?? atmGreeks(mkt), setG = (v: ManualGreeks) => setEdits({ ...edits, [mkt.pair]: v });
  const [pips, setPips] = useKept("pnl.pips", -200), [dSig, setDSig] = useKept("pnl.dSig", 0.3), [days, setDays] = useKept("pnl.days", 1);

  const dS = pips / c.pipFactor, dSigma = dSig / 100;
  const errs = marketErrors(mkt);
  if (![dS, dSigma].every(Number.isFinite) || !(days >= 0)) errs.push("市场变动要填数字,天数不能为负");
  if (mode === "option") {
    if (!(K > 0)) errs.push("行权价 K 要填正数");
    if (!(S + dS > 0) || !(sigma + dSigma > 0)) errs.push("变动后的即期和波动率要仍为正");
    if (days > T * 365 + 1e-9) errs.push("经过的天数超过了剩余期限");
  } else if (!Object.values(g).every(Number.isFinite)) errs.push("希腊字母要填数字");
  const ok = errs.length === 0;

  const res = useMemo(() => {
    if (!ok) return null;
    const move = { dS, dSigma, days, notional };
    if (mode === "manual") return { b: pnlAttribution({ delta: g.delta, gamma: g.gamma, vega: g.vegaPct * 100, thetaDay: g.thetaDay, carryDay: g.carryDay, ...move }), opt: null };
    const before: GKInputs = { S, K, rd, rf, sigma, T }, after: GKInputs = { ...before, S: S + dS, sigma: sigma + dSigma, T: Math.max(T - days / 365, 0) };
    const o = gk(cp, before);
    const b = pnlAttribution({ delta: o.deltaSpot, gamma: o.gamma, vega: o.vega, vanna: vanna(before), volga: volga(before), thetaDay: o.thetaDay, ...move }, { cp, before, after });
    return { b, opt: { now: o, after: gk(cp, after).price } };
  }, [ok, mode, g, cp, K, S, rd, rf, sigma, T, dS, dSigma, days, notional]);

  const list = res ? steps(res.b, mode) : [];
  const ends = [0, ...list.flatMap((s) => [s.from, s.to])], lo = Math.min(...ends), hi = Math.max(...ends), span = hi - lo || 1;
  const pc = (v: number) => ((v - lo) / span) * 100;
  const share = res?.b.total ? Math.abs(res.b.residual! / res.b.total) : 0;
  const tsv = () => toTsv([["项目", c.quote], ...list.map((s) => [s.label, plain(s.value, 2)])]);
  const gf = (label: string, k: keyof typeof g, step: string) => <Field label={label} value={g[k]} onChange={(v) => setG({ ...g, [k]: v })} step={step} />;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(20rem,2fr)_3fr]">
      <div className="grid content-start gap-4">
        <Card title="头寸">
          <Seg label="归因方式" value={mode} onChange={setMode} className="mb-3" options={[{ value: "option", label: "单只期权" }, { value: "manual", label: "手填希腊字母" }]} />
          {mode === "option" ? (
            <>
              <Seg label="期权方向" value={cp} onChange={setCp} className="mb-3" options={[{ value: "call", label: "Call" }, { value: "put", label: "Put" }]} />
              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1"><Field label="行权价 K" value={K} onChange={setK} step={String(10 ** -prec)} min={0} /></div>
                <Btn onClick={() => setK(+S.toFixed(prec))}>= 即期</Btn>
              </div>
            </>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {gf("Delta", "delta", "0.01")}{gf("Gamma", "gamma", "0.1")}{gf("Vega(每 1% 波动率)", "vegaPct", "0.001")}{gf("Theta(每日)", "thetaDay", "0.0001")}{gf("Carry(每日)", "carryDay", "0.0001")}
            </div>
          )}
          <Note>{mode === "option" ? "其余参数取自顶部参数栏,作为变动前的市场。" : `希腊字母按每 1 ${c.base} 名义填。`}</Note>
        </Card>
        <Card title="市场变动">
          <div className="grid grid-cols-2 gap-3">
            <Field label="即期变动" value={pips} onChange={setPips} step="10" suffix="pips" />
            <Field label="波动率变动" value={dSig} onChange={setDSig} step="0.05" suffix="%" />
            <Field label="经过天数" value={days} onChange={setDays} step="1" min={0} suffix="天" />
          </div>
          <Errors items={errs} />
        </Card>
        {res?.opt && (
          <Card title="变动前的希腊字母">
            <Row k="期权价" hint="变动后" v={`${fmt(res.opt.now.price, 6)} → ${fmt(res.opt.after, 6)}`} />
            <Row k="Delta 即期" v={fmtPct(res.opt.now.deltaSpot, 2)} />
            <Row k="Gamma" v={fmt(res.opt.now.gamma, 4)} />
            <Row k="Vega" hint="每 1% 波动率" v={fmt(res.opt.now.vegaPct, 6)} />
            <Row k="Theta" hint="每日历日" v={fmt(res.opt.now.thetaDay, 6)} />
          </Card>
        )}
      </div>

      <Card title={`归因(${c.quote},名义 ${fmt(notional, 0)} ${c.base})`} actions={<CopyBtn text={tsv} disabled={!res}>复制到 Excel</CopyBtn>} className="self-start">
        <ul>
          {list.map((s) => (
            <li key={s.label} className={`grid grid-cols-[4.5rem_1fr_6.5rem] items-center gap-3 border-b border-line/40 py-2 last:border-0 sm:grid-cols-[9rem_1fr_7.5rem] ${s.sum ? "font-semibold" : ""}`}>
              <span className="text-xs text-cloud">{s.label}{s.hint && <span className="ml-1.5 hidden font-normal text-mute sm:inline">{s.hint}</span>}</span>
              <span className="relative block h-5" aria-hidden="true">
                <span className="absolute inset-y-0 border-l border-slate2/60" style={{ left: `${pc(0)}%` }} />
                <span className="absolute inset-y-0.5 min-w-0.5 rounded-sm" style={{ left: `${pc(Math.min(s.from, s.to))}%`, width: `${(Math.abs(s.to - s.from) / span) * 100}%`, background: ink(s.color) }} />
              </span>
              <span className={`text-right font-mono text-sm ${s.sum ? (s.color === "gold" ? "text-gold" : "text-steel") : s.color === "plum" ? "text-plum" : s.value >= 0 ? "text-forest" : "text-crimson"}`}>{fmtSigned(s.value, 0)}</span>
            </li>
          ))}
        </ul>
        {res && mode === "option" && (
          <Note>{share > 0.1 ? `残差占实际损益 ${fmtPct(share, 0)},变动已超出二阶展开的范围,以全重估为准。` : `残差占实际损益 ${fmtPct(share, 1)},拆解可信。`}</Note>
        )}
      </Card>
    </div>
  );
}
