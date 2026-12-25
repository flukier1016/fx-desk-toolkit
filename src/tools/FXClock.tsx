/** 外汇时钟:北京时间大钟、四地时段带、关键时点倒计时。时段换算在 lib/clock.ts(按各地时区,含夏令时与周末) */
import { useEffect, useMemo, useState } from "react";
import { Card, Note, Row } from "../components/ui";
import { Sized } from "../components/chart";
import { ink, type Color } from "../components/ink";
import { layoutLabels } from "../lib/scale";
import {
  SESSIONS, KEY_TIMES, beijingDay, beijingHour, keyTimesOn, nextOccurrence, sessionBands, sessionState, type Span,
} from "../lib/clock";

const COLOR: Record<string, Color> = { SYD: "plum", TYO: "forest", LDN: "steel", NYC: "gold" };
const CITY_FMT = SESSIONS.map((s) => new Intl.DateTimeFormat("zh-CN", { timeZone: s.tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));

const p2 = (n: number) => String(n).padStart(2, "0");
const hm = (h: number) => { const t = Math.round(h * 60); return `${p2(Math.floor(t / 60))}:${p2(t % 60)}`; };
const weekdayOf = (day: number) => "日一二三四五六"[new Date(day).getUTCDay()];
function countdown(ms: number): string {
  const s = Math.floor(ms / 1000), d = Math.floor(s / 86400);
  return `${d ? `${d} 天 ` : ""}${p2(Math.floor((s % 86400) / 3600))}:${p2(Math.floor((s % 3600) / 60))}:${p2(s % 60)}`;
}
const short = (ms: number) => { const m = Math.ceil(ms / 60_000); return `${m >= 1440 ? `${Math.floor(m / 1440)} 天 ` : ""}${Math.floor((m % 1440) / 60)} 小时 ${m % 60} 分`; };

export default function FXClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const day = beijingDay(now), hour = beijingHour(now);
  const bands = useMemo(() => SESSIONS.map((s) => ({ s, spans: sessionBands(s, day) })), [day]);
  const marks = useMemo(() => keyTimesOn(day), [day]);
  const states = SESSIONS.map((s) => sessionState(s, now));
  const active = states.filter((x) => x.active).length;
  const upcoming = KEY_TIMES.map((k) => ({ k, at: nextOccurrence(k, now) })).sort((a, b) => a.at - b.at);
  const d = new Date(day);

  return (
    <div className="grid gap-4">
      <Card>
        <div className="text-center">
          <div className="text-xs tracking-widest text-slate2">北京时间 UTC+8</div>
          <div className="mt-1 font-mono text-5xl font-bold tabular-nums tracking-wider text-gold md:text-6xl">
            {hm(Math.floor(hour * 60) / 60)}:{p2(Math.floor(now / 1000) % 60)}
          </div>
          <div className="mt-1 text-sm text-slate2">{d.getUTCFullYear()}-{p2(d.getUTCMonth() + 1)}-{p2(d.getUTCDate())} 星期{weekdayOf(day)}</div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
          {SESSIONS.map((s, i) => (
            <div key={s.id} className="rounded-md border border-line/60 bg-panel2/50 px-2 py-1.5 text-center">
              <div className="text-[11px] text-slate2">{s.name}</div>
              <div className="font-mono text-sm font-semibold tabular-nums text-cloud">{CITY_FMT[i].format(now).replace(/^(周.)\s*/, "$1 ")}</div>
            </div>
          ))}
        </div>
      </Card>

      <Card title="今天的交易时段(横轴为北京时间)">
        <Sized>{(w) => <Bands w={w} bands={bands} marks={marks} hour={hour} />}</Sized>
        {bands.every((b) => b.spans.length === 0) && <p className="text-center text-xs text-slate2">周末休市,四地都没有时段。</p>}
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="关键时点倒计时">
          <div className="pb-2 text-center">
            <div className="text-xs text-slate2">下一个:{upcoming[0].k.label}</div>
            <div className="mt-1 font-mono text-4xl font-bold tabular-nums text-gold">{countdown(upcoming[0].at - now)}</div>
          </div>
          {upcoming.map(({ k, at }, i) => {
            const dd = beijingDay(at);
            return <Row key={k.id} k={k.label} hint={`${dd === day ? "" : `周${weekdayOf(dd)} `}${hm(beijingHour(at))}`} v={countdown(at - now)} tone={i === 0 ? "gold" : undefined} />;
          })}
        </Card>
        <Card title="谁在交易">
          <Row k="同时开市" v={`${active} 个`} tone={active >= 2 ? "gold" : undefined} hint={active >= 2 ? "重叠时段,流动性通常更好" : active === 0 ? "全球休市或交接空档" : undefined} />
          {states.map(({ session: s, active: on, until }) => (
            <Row
              key={s.id} tone={on ? "pos" : undefined} v={on ? `开市 · ${short(until)}后收` : `${short(until)}后开`}
              k={<span className="inline-flex items-center gap-1.5"><span className="inline-block size-2 rounded-full" style={{ background: ink(COLOR[s.id]), opacity: on ? 1 : 0.35 }} />{s.name}</span>}
              hint={`当地 ${hm(s.open / 60)}–${hm(s.close / 60)}`}
            />
          ))}
          <Note>时段按各地当地时间换算,夏令时自动切换;周末已剔除,各国节假日没有剔除。</Note>
        </Card>
      </div>
    </div>
  );
}

function Bands({ w, bands, marks, hour }: {
  w: number; bands: { s: (typeof SESSIONS)[number]; spans: Span[] }[]; marks: ReturnType<typeof keyTimesOn>; hour: number;
}) {
  const L = 40, R = 8, FS = 11, X = (h: number) => L + (h / 24) * (w - L - R);
  // 窄屏只标人民币时点,其余在倒计时表里
  const shown = marks.filter((m) => w > 700 || m.key.group === "cny");
  const tags = layoutLabels(shown.map((m) => ({ x: X(m.hour), text: `${hm(m.hour)} ${m.key.label}` })), FS, L, w - R);
  const top = 12 + (shown.length ? (Math.max(...tags.map((t) => t.row)) + 1) * 15 : 0);
  const step = w < 520 ? 6 : 3, bottom = top + SESSIONS.length * 32;
  const overlap = (h: number) => bands.filter((b) => b.spans.some((x) => h >= x.from && h < x.to)).length >= 2;
  const cuts = [...new Set([0, 24, ...bands.flatMap((b) => b.spans.flatMap((x) => [x.from, x.to]))])].sort((a, b) => a - b);
  return (
    <svg width={w} height={bottom + 38} role="img" aria-label="四地交易时段与关键时点,按北京时间排列" className="block font-mono" fontSize={FS}>
      {cuts.slice(1).map((c, i) => overlap((c + cuts[i]) / 2) && <rect key={c} x={X(cuts[i])} y={top} width={X(c) - X(cuts[i])} height={bottom - top} fill={ink("gold")} opacity={0.09} />)}
      {Array.from({ length: 24 / step + 1 }, (_, i) => i * step).map((h) => (
        <g key={h}>
          <line x1={X(h)} x2={X(h)} y1={top} y2={bottom + 4} stroke={ink("slate2")} strokeOpacity={0.2} />
          <text x={X(h)} y={bottom + 17} textAnchor="middle" fill={ink("slate2")}>{h}</text>
        </g>
      ))}
      {bands.map(({ s, spans }, i) => (
        <g key={s.id}>
          <text x={L - 8} y={top + i * 32 + 20} textAnchor="end" fill={ink("cloud")} className="font-sans">{s.name}</text>
          {spans.map((x) => (
            <g key={x.from}>
              <rect x={X(x.from)} y={top + i * 32 + 5} width={X(x.to) - X(x.from)} height={22} rx={4} fill={ink(COLOR[s.id])} opacity={hour >= x.from && hour < x.to ? 0.85 : 0.45} />
              {X(x.to) - X(x.from) > 88 && <text x={(X(x.from) + X(x.to)) / 2} y={top + i * 32 + 20} textAnchor="middle" fill="var(--color-ink)" fontWeight={600}>{hm(x.from)}-{hm(x.to)}</text>}
            </g>
          ))}
        </g>
      ))}
      {shown.map((m, i) => (
        <g key={m.key.id}>
          <line x1={X(m.hour)} x2={X(m.hour)} y1={top - 3} y2={bottom} stroke={ink(m.key.group === "cny" ? "gold" : "slate2")} strokeDasharray="3 3" />
          <text x={tags[i].cx} y={top - 7 - tags[i].row * 15} textAnchor="middle" fill={ink(m.key.group === "cny" ? "gold" : "slate2")} className="font-sans">{hm(m.hour)} {m.key.label}</text>
        </g>
      ))}
      <line x1={X(hour)} x2={X(hour)} y1={top - 3} y2={bottom + 4} stroke={ink("crimson")} strokeWidth={2} />
      <text x={Math.max(L + 28, Math.min(w - R - 28, X(hour)))} y={bottom + 33} textAnchor="middle" fill={ink("crimson")} fontWeight={700} className="font-sans">现在 {hm(Math.floor(hour * 60) / 60)}</text>
    </svg>
  );
}
