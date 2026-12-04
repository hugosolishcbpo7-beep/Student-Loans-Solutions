/**
 * Aetherion chart primitives — dependency-free SVG, themed to the gold/cyan identity.
 * All charts take REAL series from the API; an all-zero series renders as an honest flat line with an empty-state note.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';

const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

export function Sparkline({ values, color = 'var(--gold)', height = 34 }: { values: number[]; color?: string; height?: number }) {
  const id = useId(); const w = 120; const max = Math.max(1, ...values);
  const pts = values.map((v, i) => [(i / Math.max(1, values.length - 1)) * w, height - 3 - (v / max) * (height - 6)]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" aria-hidden>
      <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".35" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      <path d={`${d}L${w},${height}L0,${height}Z`} fill={`url(#${id})`} />
      <path d={d} fill="none" stroke={color} strokeWidth="1.6" className="spark-line" pathLength={1} />
    </svg>
  );
}

export interface Series { key: string; label: string; color: string; values: number[] }
export function AreaChart({ days, series, format = (n) => String(n), height = 200 }: { days: string[]; series: Series[]; format?: (n: number) => string; height?: number }) {
  const uid = useId(); const [hover, setHover] = useState<number | null>(null);
  // Measure the real width so text and strokes stay at true pixel size in narrow and wide widgets alike.
  const box = useRef<HTMLDivElement>(null); const [W, setW] = useState(640);
  useEffect(() => { if (!box.current) return; const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width)))); ro.observe(box.current); return () => ro.disconnect(); }, []);
  const empty = series.every((s) => s.values.every((v) => v === 0));
  const H = height, pad = { l: 52, r: 10, t: 12, b: 24 };
  const max = Math.max(1, ...series.flatMap((s) => s.values)); const nice = niceMax(max);
  const ticks = empty ? [0] : [0, 0.25, 0.5, 0.75, 1];
  const step = Math.max(1, Math.round(days.length / Math.max(2, Math.floor(W / 90))));
  const x = (i: number) => pad.l + (i / Math.max(1, days.length - 1)) * (W - pad.l - pad.r);
  const y = (v: number) => H - pad.b - (v / nice) * (H - pad.t - pad.b);
  return (
    <div className="area-chart" ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={series.map((s) => s.label).join(', ')} onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => { const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W; setHover(Math.max(0, Math.min(days.length - 1, Math.round(((px - pad.l) / (W - pad.l - pad.r)) * (days.length - 1))))); }}>
        <defs>{series.map((s) => <linearGradient key={s.key} id={`${uid}-${s.key}`} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={s.color} stopOpacity=".38" /><stop offset="1" stopColor={s.color} stopOpacity="0" /></linearGradient>)}</defs>
        {ticks.map((f) => <g key={f}><line x1={pad.l} x2={W - pad.r} y1={y(nice * f)} y2={y(nice * f)} className="grid-line" /><text x={pad.l - 6} y={y(nice * f) + 3} className="axis-label" textAnchor="end">{format(nice * f)}</text></g>)}
        {days.map((d, i) => ((i % step === 0 && days.length - 1 - i >= step / 2) || i === days.length - 1) && <text key={d} x={x(i)} y={H - 6} className="axis-label" textAnchor="middle">{fmtDay(d)}</text>)}
        {series.map((s) => { const line = s.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
          return <g key={s.key} className="area-series"><path d={`${line}L${x(days.length - 1)},${y(0)}L${x(0)},${y(0)}Z`} fill={`url(#${uid}-${s.key})`} /><path d={line} fill="none" stroke={s.color} strokeWidth="2" pathLength={1} className="area-line" /></g>; })}
        {hover !== null && <g><line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} className="hover-line" />{series.map((s) => <circle key={s.key} cx={x(hover)} cy={y(s.values[hover])} r="4" fill={s.color} className="hover-dot" />)}</g>}
      </svg>
      {hover !== null && <div className="chart-tip" style={{ left: `${(x(hover) / W) * 100}%` }}><b>{fmtDay(days[hover])}</b>{series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}: {format(s.values[hover])}</span>)}</div>}
      <div className="chart-legend">{series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label} <b>{format(s.values.reduce((a, b) => a + b, 0))}</b></span>)}{empty && <em>No activity recorded in this period yet.</em>}</div>
    </div>
  );
}
function niceMax(v: number) { const p = Math.pow(10, Math.floor(Math.log10(v))); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; }

export function Funnel({ stages, onPick }: { stages: { label: string; value: number; color: string }[]; onPick?: (label: string) => void }) {
  const max = Math.max(1, ...stages.map((s) => s.value));
  return <div className="funnel">{stages.map((s, i) => <button key={s.label} className="funnel-row" onClick={() => onPick?.(s.label)} style={{ ['--w' as any]: `${Math.max(4, (s.value / max) * 100)}%`, ['--c' as any]: s.color, animationDelay: `${i * 70}ms` }}>
    <span className="funnel-label">{s.label}</span><span className="funnel-bar"><span /></span><b>{s.value}</b></button>)}</div>;
}

/** Security-posture ring: segmented control ring + sweeping scan arc; score is passed/total of real controls. */
export function PostureRing({ score, passed, total, size = 168 }: { score: number; passed: number; total: number; size?: number }) {
  const r = 62, c = 2 * Math.PI * r; const tone = score >= 90 ? 'var(--ok)' : score >= 60 ? 'var(--warn)' : 'var(--bad)';
  const segs = useMemo(() => Array.from({ length: total }, (_, i) => i), [total]); const gap = 0.012;
  return (
    <svg className="posture-ring" width={size} height={size} viewBox="0 0 160 160" role="img" aria-label={`Security posture ${score} percent, ${passed} of ${total} controls passing`}>
      <defs><radialGradient id="pr-core"><stop offset="0" stopColor="rgba(40,224,255,.18)" /><stop offset="1" stopColor="rgba(40,224,255,0)" /></radialGradient>
        <linearGradient id="pr-sweep" x1="0" x2="1"><stop offset="0" stopColor={tone} stopOpacity="0" /><stop offset="1" stopColor={tone} stopOpacity=".55" /></linearGradient></defs>
      <circle cx="80" cy="80" r="74" fill="url(#pr-core)" />
      <circle cx="80" cy="80" r="74" className="pr-outer" />
      {segs.map((i) => { const a = i / total, len = 1 / total - gap; const on = i < passed;
        return <circle key={i} cx="80" cy="80" r={r} fill="none" stroke={on ? tone : 'rgba(139,154,192,.22)'} strokeWidth="9" strokeDasharray={`${len * c} ${c}`} strokeDashoffset={-a * c} transform="rotate(-90 80 80)" className={on ? 'pr-seg on' : 'pr-seg'} style={{ animationDelay: `${i * 90}ms` }} />; })}
      <g className="pr-sweep"><path d="M80 80 L80 8 A72 72 0 0 1 142 44 Z" fill="url(#pr-sweep)" /></g>
      <circle cx="80" cy="80" r="46" className="pr-inner" />
      <path d="M80 54 l17 7 v12 c0 11 -7 19 -17 23 c-10 -4 -17 -12 -17 -23 v-12 z" className="pr-shield" style={{ stroke: tone }} />
      <text x="80" y="84" textAnchor="middle" className="pr-score">{score}</text>
      <text x="80" y="118" textAnchor="middle" className="pr-sub">{passed}/{total} controls</text>
    </svg>
  );
}

export function Donut({ parts, size = 120, label }: { parts: { label: string; value: number; color: string }[]; size?: number; label?: string }) {
  const total = parts.reduce((a, p) => a + p.value, 0); const r = 46, c = 2 * Math.PI * r; let acc = 0;
  return <svg width={size} height={size} viewBox="0 0 120 120" role="img" aria-label={label}>
    <circle cx="60" cy="60" r={r} fill="none" stroke="rgba(139,154,192,.18)" strokeWidth="12" />
    {total > 0 && parts.map((p) => { const len = (p.value / total) * c; const el = <circle key={p.label} cx="60" cy="60" r={r} fill="none" stroke={p.color} strokeWidth="12" strokeDasharray={`${len} ${c}`} strokeDashoffset={-acc} transform="rotate(-90 60 60)" className="donut-seg" />; acc += len; return el; })}
    <text x="60" y="58" textAnchor="middle" className="pr-score small">{total}</text><text x="60" y="76" textAnchor="middle" className="pr-sub">{label}</text>
  </svg>;
}
