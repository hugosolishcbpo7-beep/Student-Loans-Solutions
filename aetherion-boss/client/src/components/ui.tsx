import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Glyph, type GlyphKind } from '../three/Glyph';
import { webglAvailable } from '../three/support';
import { useApp } from '../state';
import { ApiError } from '../api';
import { liveSync } from '../live';

export function Glyph3D({ kind, size = 64 }: { kind: GlyphKind; size?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const { quality, reducedMotion } = useApp();
  useEffect(() => {
    if (!ref.current || quality === 'off' || !webglAvailable()) return;
    const g = new Glyph(ref.current, kind, reducedMotion);
    return () => g.dispose();
  }, [kind, quality, reducedMotion]);
  return <div ref={ref} className="glyph" style={{ width: size, height: size }} aria-hidden>{(quality === 'off') && <span className="glyph-fallback">◆</span>}</div>;
}

/** Real-data 3D column chart (shared WebGL stage) with an accessible HTML legend; a flat bar list when 3D is off. */
export function Chart3DView({ data, height = 180, title }: { data: { label: string; value: number; color?: string }[]; height?: number; title?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const { quality, reducedMotion } = useApp();
  const key = JSON.stringify(data);
  const threeOn = quality !== 'off' && webglAvailable();
  useEffect(() => {
    if (!ref.current || !threeOn || !data.length) return;
    let c: { dispose(): void } | null = null; let dead = false;
    import('../three/Chart3D').then(({ Chart3D }) => { if (!dead && ref.current) c = new Chart3D(ref.current, data, reducedMotion); });
    return () => { dead = true; c?.dispose(); };
  }, [key, threeOn, reducedMotion]);  
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <figure className="chart3d" aria-label={title}>
      {threeOn && <div ref={ref} className="chart3d-stage" style={{ height }} aria-hidden />}
      <figcaption className="chart3d-legend">{data.map((d) => <span key={d.label} className="chart3d-item"><i style={{ background: TONE_CSS[d.color ?? 'gold'] ?? d.color }} />{d.label}<b>{d.value}</b>{!threeOn && <em style={{ width: `${(d.value / max) * 100}%` }} />}</span>)}</figcaption>
    </figure>
  );
}
const TONE_CSS: Record<string, string> = { gold: '#d4a73a', cyan: '#28e0ff', blue: '#3a7bff', ok: '#3ddc97', warn: '#ffb020', bad: '#ff4d6d', violet: '#a78bfa' };

export function PageHeader({ glyph, title, subtitle, actions }: { glyph: GlyphKind; title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <Glyph3D kind={glyph} size={72} />
      <div className="page-title"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
      <div className="page-actions">{actions}</div>
    </header>
  );
}

export const Panel = ({ title, children, actions, className = '' }: { title?: ReactNode; children: ReactNode; actions?: ReactNode; className?: string }) => (
  <section className={`panel ${className}`}>{(title || actions) && <div className="panel-head"><h3>{title}</h3><div>{actions}</div></div>}{children}</section>
);

export const Badge = ({ tone = 'muted', children }: { tone?: 'gold' | 'cyan' | 'ok' | 'warn' | 'bad' | 'muted' | 'blue'; children: ReactNode }) => <span className={`badge badge-${tone}`}>{children}</span>;

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: string }) {
  return <div className={`stat ${tone ? `stat-${tone}` : ''}`}><div className="stat-label">{label}</div><div className="stat-value">{value}</div>{hint && <div className="stat-hint">{hint}</div>}</div>;
}

/** 3D progress ring (the document log's visual language, used across the system): a tilted, floating ring that fills
 *  to `pct`, with the value on a raised face. `size` in px; `tone` picks the fill colour. */
export function Ring3D({ pct, label, size = 132, tone = 'ok', title }: { pct: number; label?: string; size?: number; tone?: 'ok' | 'gold' | 'warn' | 'bad' | 'cyan'; title?: string }) {
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  return <div className={`esign-ring3d ring-${tone} ${size < 80 ? 'mini' : ''}`} style={{ ['--p' as any]: p, width: size, height: size }} role="img" aria-label={title ?? `${p}%${label ? ` — ${label}` : ''}`} title={title}>
    <div className="esign-ring-face"><b>{p}%</b>{label && size >= 80 && <small>{label}</small>}</div></div>;
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as ApiError;
  if (e.code === 'agent_signature_required') {   // only the client signs: say who must adopt a signature, and link to where
    const d = (e.details ?? {}) as { agent_name?: string; is_me?: boolean };
    return <div className="error-note" role="alert"><strong>{e.message}</strong>
      <p className="row wrap"><a className="btn sm btn-gold" href="/account#my-signature">{d.is_me ? 'Adopt my signature now →' : 'Open My Account → My signature →'}</a>
        {!d.is_me && <small>You are signed in as someone else. {d.agent_name ?? 'The assigned agent'} signs in with their own account and adopts it there (once) — or assign the client to an agent who already has.</small>}</p></div>;
  }
  const details = e.details && typeof e.details === 'object' ? JSON.stringify(e.details, null, 1).slice(0, 600) : '';
  return <div className="error-note" role="alert"><strong>{e.message ?? String(error)}</strong>{details && details !== '{}' && <pre>{details}</pre>}</div>;
}

/** Load-on-mount hook with reload. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null); const [error, setError] = useState<unknown>(null); const [loading, setLoading] = useState(true);
  const run = () => { setLoading(true); fn().then((d) => { setData(d); setError(null); }).catch(setError).finally(() => setLoading(false)); };
  useEffect(run, deps);  
  // Whole-system sync: when anything changes anywhere in the tenant, re-read quietly; the screen only re-renders when its
  // data actually changed (so unrelated changes never disturb what someone is typing).
  const latest = useRef(fn); latest.current = fn;
  useEffect(() => {
    const h = () => { latest.current().then((d) => { setData((prev) => (JSON.stringify(prev) === JSON.stringify(d) ? prev : d)); setError(null); }).catch(() => undefined); };
    liveSync.addEventListener('change', h); return () => liveSync.removeEventListener('change', h);
  }, []);
  return { data, error, loading, reload: run, setData };
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

export function Empty({ children }: { children: ReactNode }) { return <div className="empty">{children}</div>; }

export const statusTone = (s: string): any => ({
  succeeded: 'ok', published: 'ok', active: 'ok', online: 'ok', converted: 'ok', approved: 'ok', settled: 'ok', reconciled: 'ok', done: 'ok', verified_data: 'cyan',
  executed_action: 'gold', ai_suggestion: 'blue', pending: 'warn', pending_approval: 'warn', waiting_approval: 'warn', draft: 'warn', submitted: 'blue', running: 'blue', dispatching: 'blue', in_progress: 'blue',
  failed: 'bad', denied: 'bad', rejected: 'bad', unavailable: 'bad', offline: 'bad', critical: 'bad', lost: 'bad', unreachable: 'bad', warning: 'warn', unconfigured: 'muted',
}[s] ?? 'muted');
