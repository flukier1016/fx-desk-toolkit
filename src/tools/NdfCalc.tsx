/** NDF:由报价反推当地货币收益率、与境内远期比价差、旧头寸估值和定盘损益 */
import { useEffect, useMemo, useState } from "react";
import { NDF_CCYS, ndfFair, ndfSettle, ndfValue, ndfYield, yieldGap, yieldSpread } from "../lib/ndf";
import { isRecord, load, numRows, oneOf, save } from "../state/store";
import { TENORS } from "../lib/conventions";
import { fmt, fmtPct, fmtSigned } from "../lib/format";
import { Btn, Card, Errors, Field, Note, Row, Seg, type Tone } from "../components/ui";
import { LineChart } from "../components/chart";

interface Form { S: number; F: number; at: number; usd: number; days: number; onshore: number; onAt: number; local: number; K: number; notional: number; side: "buy" | "sell"; fix: number } // at、onAt:F 和境内远期是按多少天填的
const start = (ccy: string): Form => { const { init } = NDF_CCYS.find((x) => x.ccy === ccy)!; return { ...init, at: 91, days: 91, onshore: NaN, onAt: NaN, local: NaN, K: init.F, notional: 1_000_000, side: "buy", fix: init.S }; };
const KEY = "fx-ndf-v1", NUMS = ["S", "F", "at", "usd", "days", "onshore", "onAt", "local", "K", "notional", "fix"] as const;
interface Saved { ccy: string; forms: Record<string, Form> }
const parse = (r: unknown): Saved | null => isRecord(r) ? {
  ccy: oneOf(r.ccy, NDF_CCYS.map((x) => x.ccy)) ?? "CNY",
  forms: Object.fromEntries(Object.entries(numRows(r.forms, NUMS)).map(([k, v]) => [k, { ...v, side: isRecord(r.forms) && isRecord(r.forms[k]) && r.forms[k].side === "sell" ? "sell" : "buy" }])),
} : null;
const sign = (x: number): Tone | undefined => (!Number.isFinite(x) || Math.abs(x) < 1e-12 ? undefined : x > 0 ? "pos" : "neg");

export default function NdfCalc() {
  const [{ ccy, forms }, setSt] = useState<Saved>(() => load(KEY, parse, { ccy: "CNY", forms: {} }));
  useEffect(() => save(KEY, { ccy, forms }), [ccy, forms]);
  const setCcy = (v: string) => setSt((s) => ({ ...s, ccy: v }));
  const def = NDF_CCYS.find((x) => x.ccy === ccy)!, f = forms[ccy] ?? start(ccy);
  const set = (patch: Partial<Form>) => setSt((s) => ({ ...s, forms: { ...s.forms, [ccy]: { ...f, ...patch } } }));
  const { S, usd, days, K, notional, fix } = f, side = f.side === "buy" ? 1 : -1, step = String(10 ** -def.prec);
  // 报价只属于填它时的那个期限。换了期限:NDF 沿用那条报价的收益率推一个,境内远期空着不比较
  const at = Number.isFinite(f.at) ? f.at : days, mine = at === days, F = mine ? f.F : ndfFair(S, ndfYield(S, f.F, usd, at, def.basis), usd, days, def.basis);
  const onshore = f.onAt === days || !Number.isFinite(f.onAt) ? f.onshore : NaN;

  const errs: string[] = [];
  if (!(S > 0 && F > 0)) errs.push("即期和 NDF 要填正数");
  if (!Number.isFinite(usd)) errs.push("美元利率要填数字");
  if (!(days > 0)) errs.push("天数要填正数");
  const ok = errs.length === 0;
  const y = ok ? ndfYield(S, F, usd, days, def.basis) : NaN, gap = ok && onshore > 0 ? yieldGap(F, onshore, S, usd, days, def.basis) : NaN;
  const posErrs: string[] = [];
  if (!(K > 0 && notional > 0)) posErrs.push("约定价和名义要填正数");
  if (!(fix > 0)) posErrs.push("假设的定盘价要填正数");
  const posOk = ok && K > 0 && notional > 0;

  const curve = useMemo((): [number, number][] => {
    if (!posOk) return [];
    const w = fix > 0 ? Math.max(0.06, 1.4 * Math.abs(Math.log(fix / K))) : 0.06; // 按比例取点,汇率不会画到零以下
    return Array.from({ length: 81 }, (_, i) => { const x = K * Math.exp(-w + (2 * w * i) / 80); return [x, ndfSettle(side, notional, K, x)]; });
  }, [posOk, K, notional, side, fix]);

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="报价" className="md:col-span-2" actions={<Btn disabled={!forms[ccy]} onClick={() => setSt((s) => { const { [ccy]: _, ...rest } = s.forms; return { ...s, forms: rest }; })}>恢复示例</Btn>}>
        <Seg label="币种" value={ccy} onChange={setCcy} className="mb-3" options={NDF_CCYS.map((x) => ({ value: x.ccy, label: `USD/${x.ccy} ${x.name}` }))} />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Field label={`即期(${ccy} / 1 USD)`} value={S} onChange={(v) => set({ S: v })} step={step} min={0} />
          <Field label={`${days > 0 ? `${fmt(days, 0)} 天的 ` : ""}NDF 报价`} value={mine ? F : NaN} onChange={(v) => set({ F: v, at: days })} step={step} min={0} placeholder={mine ? "" : fmt(F, def.prec).replace(/,/g, "")} />
          <Field label="美元利率(ACT/360)" value={+(usd * 100).toFixed(6)} onChange={(v) => set({ usd: v / 100 })} step="0.05" suffix="%" />
          <Field label="天数" value={days} onChange={(v) => set({ days: v })} step="1" min={1} />
        </div>
        <div className="mt-2 flex flex-wrap gap-2">{TENORS.map((t) => <Btn key={t.label} onClick={() => set({ days: t.days })}>{t.label}</Btn>)}</div>
        <Errors items={errs} />
        {ok && !mine && <Note>{fmt(days, 0)} 天的报价还没填,先按 {fmt(at, 0)} 天报价的收益率推算。</Note>}
        <Note>这页自己一套参数,不读顶部参数栏;初始数字是示例,不是行情。</Note>
      </Card>

      <Card title="隐含收益率">
        <Row k={`${ccy} 隐含收益率`} hint={def.basis} v={fmtPct(y, 3)} tone="gold" />
        <Row k="点差 NDF − 即期" v={ok ? fmtSigned(F - S, def.prec) : "—"} />
        <Row k="点差年化" hint="(F/S − 1) × 365/天数" v={ok ? fmtPct(((F / S - 1) * 365) / days, 3) : "—"} />
        <Row k="利差" hint={`${ccy} 隐含 − 美元,同按 ${def.basis}`} v={ok ? fmtPct(yieldSpread(y, usd, def.basis), 3) : "—"} />
        <div className="mt-3 grid grid-cols-2 gap-3">
          <Field label="境内远期(选填)" value={onshore} onChange={(v) => set({ onshore: v, onAt: days })} step={step} min={0} placeholder="留空不比较" />
          <Field label={`境内 ${ccy} 利率(选填)`} value={+(f.local * 100).toFixed(6)} onChange={(v) => set({ local: v / 100 })} step="0.05" suffix="%" placeholder="留空不比较" />
        </div>
        <Row k="NDF − 境内" v={onshore > 0 && ok ? fmtSigned(F - onshore, def.prec) : "—"} tone={sign(F - onshore)} />
        <Row k="收益率差" hint="离岸 − 境内" v={Number.isFinite(gap) ? `${fmtSigned(gap * 1e4, 1)} bp` : "—"} tone={sign(gap)} />
        <Row k="按境内利率的公允 NDF" v={ok && Number.isFinite(f.local) ? fmt(ndfFair(S, f.local, usd, days, def.basis), def.prec) : "—"} />
        <Note>为正说明离岸要求的 {ccy} 收益率更高,常见于贬值预期升温或境内外资金流动受限。</Note>
      </Card>

      <Card title="已有头寸">
        <Seg label="方向" value={f.side} onChange={(v) => set({ side: v })} className="mb-3" options={[{ value: "buy", label: `买 USD 卖 ${ccy}`, tone: "pos" }, { value: "sell", label: `卖 USD 买 ${ccy}`, tone: "neg" }]} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="约定价 K" value={K} onChange={(v) => set({ K: v })} step={step} min={0} />
          <Field label="名义 USD" value={notional} onChange={(v) => set({ notional: v })} step="100000" min={0} />
          <Field label="假设的定盘价" value={fix} onChange={(v) => set({ fix: v })} step={step} min={0} />
        </div>
        <div className="mt-2">
          <Row k="今天的现值" hint="按上面的 NDF" v={posOk ? `${fmtSigned(ndfValue(side, notional, K, F, usd, days), 0)} USD` : "—"} tone="gold" />
          <Row k="按假设定盘结算" v={posOk && fix > 0 ? `${fmtSigned(ndfSettle(side, notional, K, fix), 0)} USD` : "—"} tone={posOk && fix > 0 ? sign(ndfSettle(side, notional, K, fix)) : undefined} />
        </div>
        <Errors items={posErrs} />
        <Note>结算额 = 名义 ×(1 − K ÷ 定盘价),全部以美元收付,当地货币不交割。</Note>
      </Card>

      <Card title="结算额随定盘价变化(USD)" className="md:col-span-2">
        {posOk ? <LineChart label="NDF 结算额" series={[{ pts: curve, color: "gold" }]} signedFill includeZero xFmt={(x) => fmt(x, Math.min(def.prec, 3))} yFmt={(v) => fmtSigned(v, 0)} height={240}
          marks={[{ x: K, label: `K ${fmt(K, def.prec)}`, color: "steel" }, { x: F, label: `NDF ${fmt(F, def.prec)}`, color: "cloud" }]} /> : <p className="py-10 text-center text-xs text-slate2">输入修正后显示。</p>}
        <Note>定盘:{def.fixing},一般在结算日前两个当地营业日。</Note>
      </Card>
    </div>
  );
}
