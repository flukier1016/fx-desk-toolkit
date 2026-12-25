/** 手写 SVG 图表。按容器实际宽度画,不靠 viewBox 缩放:否则手机上 10px 的刻度会缩成 4px */
import { useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { layoutLabels, niceTicks, paddedRange } from "../lib/scale";
import { ink, type Color } from "./ink";

const FS = 11;

/** 容器宽度(px) */
export function Sized({ children, min = 260 }: { children: (width: number) => ReactNode; min?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setW(Math.max(min, Math.floor(el.clientWidth))));
    setW(Math.max(min, Math.floor(el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [min]);
  return <div ref={ref} className="w-full">{w > 0 && children(w)}</div>;
}

export interface Series { pts: [number, number][]; color: Color; dash?: boolean; label?: string; }
export interface Mark { x: number; label: string; color: Color; dash?: boolean; }
export interface Dot { x: number; y: number; label?: string; color: Color; }

interface LineProps {
  label: string;               // 给读屏软件的整图描述
  series: Series[];             // 共用同一组横坐标,悬停时一起读数
  overlays?: Series[];          // 横坐标不同的参考线,只画不读
  marks?: Mark[];              // 竖线(行权价、现价、障碍…)
  dots?: Dot[];
  height?: number;
  xFmt: (x: number) => string;
  yFmt: (y: number) => string;
  xTicks?: { x: number; label: string }[]; // 自定义刻度,缺省自动取整
  includeZero?: boolean;       // y 轴必须含 0,并画零线
  signedFill?: boolean;        // 第一条曲线与零线之间按盈亏上色
  xTitle?: string;
  yTitle?: string;
}

/** 标签压在线上时,用卡片底色描一圈边,字仍然读得清 */
const HALO = { paintOrder: "stroke", stroke: "var(--color-panel)", strokeWidth: 4, strokeLinejoin: "round" } as const;

export function LineChart(p: LineProps) {
  return <Sized>{(w) => <Lines {...p} w={w} />}</Sized>;
}

function Lines({ label, series, overlays = [], marks = [], dots = [], height = 260, xFmt, yFmt, xTicks, includeZero, signedFill, xTitle, yTitle, w }: LineProps & { w: number }) {
  const uid = useId();
  const [hover, setHover] = useState<number | null>(null);
  const all = [...series, ...overlays].flatMap((s) => s.pts).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  const xs = all.map((q) => q[0]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const [y0, y1] = paddedRange([...all.map((q) => q[1]), ...dots.map((d) => d.y)], 0.08, includeZero ? 0 : undefined);

  const shown = marks.filter((m) => m.x >= x0 && m.x <= x1);
  const yT = niceTicks(y0, y1, height < 220 ? 4 : 5);
  const L = Math.max(...yT.map((y) => yFmt(y).length), 3) * FS * 0.62 + 10, R = 12, B = xTitle ? 38 : 24;
  const X = (x: number) => L + ((x - x0) / (x1 - x0 || 1)) * (w - L - R);
  const tags = layoutLabels(shown.map((m) => ({ x: X(m.x), text: m.label })), FS, L, w - R);
  const T = 10 + (tags.length ? (Math.max(...tags.map((t) => t.row)) + 1) * (FS + 4) : 0) + (yTitle ? 14 : 0);
  const Y = (y: number) => height - B - ((y - y0) / (y1 - y0)) * (height - T - B);

  const path = (pts: [number, number][]) => {
    let pen = false, d = "";
    for (const [x, y] of pts) { // 坏点处断开,不把 NaN 连成直线
      if (!Number.isFinite(x) || !Number.isFinite(y)) { pen = false; continue; }
      d += `${pen ? "L" : "M"}${X(x).toFixed(1)},${Y(y).toFixed(1)}`; pen = true;
    }
    return d;
  };
  const ticks = xTicks ?? niceTicks(x0, x1, Math.max(2, Math.floor((w - L - R) / 90))).map((x) => ({ x, label: xFmt(x) }));
  const main = series[0].pts;
  const zeroY = Y(Math.min(Math.max(0, y0), y1));

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const x = x0 + ((e.clientX - e.currentTarget.getBoundingClientRect().left - L) / (w - L - R)) * (x1 - x0);
    let best = -1;
    main.forEach(([px, py], i) => { if (Number.isFinite(py) && (best < 0 || Math.abs(px - x) < Math.abs(main[best][0] - x))) best = i; });
    setHover(best < 0 ? null : best);
  };
  const h = hover !== null && hover < main.length ? main[hover] : null;

  if (all.length < 2) return <p className="py-10 text-center text-xs text-slate2">没有可画的点,请检查输入。</p>;
  return (
    <svg width={w} height={height} role="img" aria-label={label} className="block touch-pan-y select-none font-mono" fontSize={FS}
      onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      {yT.map((y) => (
        <g key={y}>
          <line x1={L} x2={w - R} y1={Y(y)} y2={Y(y)} stroke={ink("slate2")} strokeOpacity={includeZero && y === 0 ? 0.8 : 0.18} strokeDasharray={includeZero && y === 0 ? "5 4" : undefined} />
          <text x={L - 6} y={Y(y) + 4} textAnchor="end" fill={ink("slate2")}>{yFmt(y)}</text>
        </g>
      ))}
      {ticks.map((t) => (
        <g key={t.label + t.x}>
          <line x1={X(t.x)} x2={X(t.x)} y1={height - B} y2={height - B + 4} stroke={ink("slate2")} strokeOpacity={0.6} />
          <text x={Math.max(L, Math.min(w - R, X(t.x)))} y={height - B + 16} textAnchor={X(t.x) > w - R - 24 ? "end" : X(t.x) < L + 8 ? "start" : "middle"} fill={ink("slate2")}>{t.label}</text>
        </g>
      ))}
      <line x1={L} x2={w - R} y1={height - B} y2={height - B} stroke={ink("slate2")} strokeOpacity={0.5} />
      {xTitle && <text x={(L + w - R) / 2} y={height - 5} textAnchor="middle" fill={ink("slate2")} className="font-sans">{xTitle}</text>}
      {yTitle && <text x={2} y={11} fill={ink("slate2")} className="font-sans">{yTitle}</text>}

      {signedFill && (
        <>
          <clipPath id={`${uid}p`}><rect x={L} y={0} width={w - L - R} height={Math.max(zeroY, 0)} /></clipPath>
          <clipPath id={`${uid}n`}><rect x={L} y={zeroY} width={w - L - R} height={Math.max(height - zeroY, 0)} /></clipPath>
          {(["p", "n"] as const).map((k) => (
            <path key={k} d={`${path(main)}L${X(main[main.length - 1][0])},${zeroY}L${X(main[0][0])},${zeroY}Z`}
              fill={ink(k === "p" ? "forest" : "crimson")} fillOpacity={0.18} clipPath={`url(#${uid}${k})`} />
          ))}
        </>
      )}
      {shown.map((m, i) => (
        <g key={m.label}>
          <line x1={X(m.x)} x2={X(m.x)} y1={T - 2} y2={height - B} stroke={ink(m.color)} strokeWidth={1.2} strokeDasharray={m.dash === false ? undefined : "4 3"} />
          <text x={tags[i].cx} y={T - 6 - tags[i].row * (FS + 4)} textAnchor="middle" fill={ink(m.color)} {...HALO}>{m.label}</text>
        </g>
      ))}
      {[...overlays, ...series].map((s, i) => <path key={i} d={path(s.pts)} fill="none" stroke={ink(s.color)} strokeWidth={2} strokeLinejoin="round" strokeDasharray={s.dash ? "5 4" : undefined} />)}
      {dots.map((d) => {
        const cx = X(d.x), cy = Y(d.y), above = cy > T + 20;
        return (
          <g key={`${d.x}${d.label}`}>
            <circle cx={cx} cy={cy} r={4} fill={ink(d.color)} stroke="var(--color-panel)" strokeWidth={1.5} />
            {d.label && <text x={cx} y={above ? cy - 9 : cy + 18} fill={ink(d.color)} {...HALO} textAnchor={cx > w - 70 ? "end" : cx < L + 40 ? "start" : "middle"}>{d.label}</text>}
          </g>
        );
      })}
      {h && (
        <g pointerEvents="none">
          <line x1={X(h[0])} x2={X(h[0])} y1={T} y2={height - B} stroke={ink("cloud")} strokeOpacity={0.5} />
          {series.map((s, i) => { const q = s.pts[hover!]; return q && Number.isFinite(q[1]) ? <circle key={i} cx={X(q[0])} cy={Y(q[1])} r={3.5} fill={ink(s.color)} /> : null; })}
          <Tip x={X(h[0])} y={T + 4} w={w} lines={[xFmt(h[0]), ...series.map((s) => `${s.label ? `${s.label} ` : ""}${yFmt(s.pts[hover!]?.[1] ?? NaN)}`)]} />
        </g>
      )}
    </svg>
  );
}

function Tip({ x, y, w, lines }: { x: number; y: number; w: number; lines: string[] }) {
  const tw = Math.max(...lines.map((l) => [...l].reduce((a, c) => a + (c.charCodeAt(0) > 0x2e80 ? 1 : 0.62), 0))) * FS + 14;
  const left = x + tw + 12 > w ? x - tw - 8 : x + 8;
  return (
    <g>
      <rect x={left} y={y} width={tw} height={lines.length * 15 + 8} rx={5} fill="var(--color-panel2)" stroke="var(--color-line)" />
      {lines.map((l, i) => <text key={i} x={left + 7} y={y + 16 + i * 15} fill={ink(i ? "cloud" : "slate2")}>{l}</text>)}
    </g>
  );
}

/** 图例:颜色之外再给文字,线型不同也画出来 */
export function Legend({ items }: { items: { color: Color; label: string; dash?: boolean }[] }) {
  return (
    <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate2">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <svg width="18" height="8" aria-hidden="true"><line x1="0" x2="18" y1="4" y2="4" stroke={ink(i.color)} strokeWidth="2.5" strokeDasharray={i.dash ? "4 3" : undefined} /></svg>
          {i.label}
        </li>
      ))}
    </ul>
  );
}
