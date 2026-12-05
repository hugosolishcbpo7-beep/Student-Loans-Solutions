import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, money, when } from '../api';
import { useApp } from '../state';
import { Globe } from '../components/Globe';
import { Badge, useLoad, ErrorNote, Chart3DView } from '../components/ui';
import { AreaChart, Funnel, PostureRing, Sparkline, Donut } from '../components/charts';
import type { NetNode } from '../three/CommandScene';

const KINDS: { k: NetNode['kind']; label: string }[] = [{ k: 'tenant', label: 'Tenants' }, { k: 'business', label: 'Businesses' }, { k: 'agent', label: 'Sun Studio agents' }, { k: 'service', label: 'Services' }];
const WIDGETS = ['revenue', 'leads', 'pipeline', 'operations', 'agreements', 'portfolio', 'activity', 'queue', 'health', 'events'] as const;
type WidgetKey = typeof WIDGETS[number];
const TITLES: Record<WidgetKey, string> = { revenue: 'Revenue & cash flow', leads: 'Lead generation', pipeline: 'Sales pipeline', operations: 'Workforce · BPO · Academy', agreements: 'Agreements', queue: 'Approvals & priority tasks', portfolio: 'Business portfolio', activity: 'Audit timeline', health: 'Platform health', events: 'Live system events' };
const SPAN: Record<WidgetKey, string> = { revenue: 'w8', leads: 'w4', pipeline: 'w4', operations: 'w4', agreements: 'w4', queue: 'w6', portfolio: 'w6', activity: 'w6', health: 'w6', events: 'w12' };
// default order pairs widgets of similar height on each row
const PIPE_COLORS: Record<string, string> = { new: '#28e0ff', contacted: '#3a7bff', qualified: '#a78bfa', converted: '#d4a73a', lost: '#5d6a8f' };
const AG_COLORS: Record<string, string> = { draft: '#5d6a8f', sent: '#28e0ff', viewed: '#3a7bff', partially_signed: '#a78bfa', completed: '#d4a73a', voided: '#ff4d6d', expired: '#ffb020' };

function useLayout(userId: string | undefined) {
  const key = `aeth.dash.${userId ?? 'anon'}`;
  const read = (): { order: WidgetKey[]; hidden: WidgetKey[] } => { try { const v = JSON.parse(localStorage.getItem(key) ?? 'null'); if (v?.order) return { order: [...v.order.filter((k: WidgetKey) => WIDGETS.includes(k)), ...WIDGETS.filter((k) => !v.order.includes(k))], hidden: v.hidden ?? [] }; } catch { /* storage unavailable */ } return { order: [...WIDGETS], hidden: [] }; };
  const [layout, set] = useState(read);
  const save = (l: typeof layout) => { set(l); try { localStorage.setItem(key, JSON.stringify(l)); } catch { /* storage unavailable */ } };
  return { layout, save, reset: () => save({ order: [...WIDGETS], hidden: [] }) };
}

export default function MissionControl() {
  const nav = useNavigate();
  const { me, events, tenantId } = useApp();
  const ov = useLoad(() => api('/mission/overview'), [tenantId]);
  const net = useLoad(() => api('/mission/network'), [tenantId]);
  const scene = useLoad(() => api('/designer/effective/scene/command_center').then((r) => r.effective), [tenantId]);
  const [kinds, setKinds] = useState<NetNode['kind'][]>(KINDS.map((x) => x.k));
  const [sel, setSel] = useState<NetNode | null>(null);
  const [customize, setCustomize] = useState(false); const [drag, setDrag] = useState<WidgetKey | null>(null);
  const { layout, save, reset } = useLayout(me?.user.id);
  const rangeKey = `aeth.dash.range.${me?.user.id ?? 'anon'}`;
  const [range, setRangeState] = useState<number>(() => { try { const v = Number(localStorage.getItem(rangeKey)); return [7, 30, 90].includes(v) ? v : 30; } catch { return 30; } });
  const setRange = (v: number) => { setRangeState(v); try { localStorage.setItem(rangeKey, String(v)); } catch { /* storage unavailable */ } };
  const ex = useLoad(() => api(`/mission/executive?days=${range}`), [tenantId, range]);
  useEffect(() => { const t = setInterval(() => { ov.reload(); ex.reload(); }, 20000); return () => clearInterval(t); }, [tenantId]);  
  const nodes = useMemo(() => net.data?.nodes ?? [], [net.data]);
  const e = ex.data; const o = ov.data;

  const k = useMemo(() => {
    if (!e) return null;
    const inbound = e.revenue.map((d: any) => Number(d.inbound_minor)); const leads = e.leadsDaily.map((d: any) => d.created);
    const created30 = leads.reduce((a: number, b: number) => a + b, 0); const conv30 = e.leadsDaily.reduce((a: number, d: any) => a + d.converted, 0);
    const open = e.pipeline.filter((p: any) => ['new', 'contacted', 'qualified'].includes(p.status)).reduce((a: number, p: any) => a + p.n, 0);
    return { inbound, leads, revenue30: inbound.reduce((a: number, b: number) => a + b, 0), created30, convRate: created30 ? Math.round((conv30 / created30) * 100) : null, open,
      sla: e.bpo.resolved_7d ? Math.round((e.bpo.within_sla_7d / e.bpo.resolved_7d) * 100) : null };
  }, [e]);

  const widget = (key: WidgetKey): ReactNode => {
    if (!e || !k) return <div className="skeleton" />;
    switch (key) {
      case 'revenue': return <><AreaChart days={e.revenue.map((d: any) => d.day)} format={(n) => money(n)} series={[{ key: 'in', label: 'Inbound settled', color: '#d4a73a', values: k.inbound }, { key: 'out', label: 'Outbound', color: '#28e0ff', values: e.revenue.map((d: any) => Number(d.outbound_minor)) }]} />
        {e.finance.payments > 0 && e.finance.internal_only === e.finance.payments && <p className="fine">All {e.finance.payments} payment records are internal ledger entries — no external payment network is connected.</p>}</>;
      case 'leads': return <AreaChart height={200} days={e.leadsDaily.map((d: any) => d.day)} series={[{ key: 'c', label: 'New leads', color: '#28e0ff', values: k.leads }, { key: 'v', label: 'Converted', color: '#d4a73a', values: e.leadsDaily.map((d: any) => d.converted) }]} />;
      case 'pipeline': return <Funnel stages={e.pipeline.map((p: any) => ({ label: p.status, value: p.n, color: PIPE_COLORS[p.status] }))} onPick={() => nav('/crm')} />;
      case 'operations': return <div className="ops-grid">
        <button className="ops-cell" onClick={() => nav('/workforce')}><small>Shifts today</small><b>{e.today.clocked_in}/{e.today.shifts}</b><span>clocked in</span></button>
        <button className="ops-cell" onClick={() => nav('/bpo')}><small>BPO open</small><b>{e.bpo.open}</b><span className={e.bpo.breached ? 'bad' : ''}>{e.bpo.breached} past SLA</span></button>
        <button className="ops-cell" onClick={() => nav('/bpo')}><small>SLA · 7 days</small><b>{k.sla === null ? '—' : `${k.sla}%`}</b><span>{e.bpo.within_sla_7d}/{e.bpo.resolved_7d} on time</span></button>
        <button className="ops-cell" onClick={() => nav('/academy')}><small>Academy</small><b>{e.academy.completed}/{e.academy.enrolled}</b><span>{e.academy.certificates} certificates</span></button></div>;
      case 'agreements': { const parts = e.agreements.map((a: any) => ({ label: a.status, value: a.n, color: AG_COLORS[a.status] ?? '#5d6a8f' }));
        return <div className="row center gap"><Donut parts={parts} label="packets" /><ul className="legend-list">{parts.length === 0 ? <li className="muted">No agreement packets yet.</li> : parts.map((p: any) => <li key={p.label}><i style={{ background: p.color }} />{p.label.replace('_', ' ')} <b>{p.value}</b></li>)}</ul></div>; }
      case 'queue': return <div className="queue-list">
        {e.approvals.map((a: any) => <button key={a.id} className="q-row" onClick={() => nav('/approvals')}><Badge tone="warn">approval</Badge><span>{a.summary}</span><time>{when(a.created_at)}</time></button>)}
        {e.tasks.map((t: any) => <button key={t.id} className="q-row" onClick={() => nav('/tasks')}><Badge tone={t.due_at && new Date(t.due_at) < new Date() ? 'bad' : 'cyan'}>task</Badge><span>{t.title}</span><time>{t.due_at ? when(t.due_at) : 'no due date'}</time></button>)}
        {!e.approvals.length && !e.tasks.length && <p className="muted small">Nothing waiting. Approvals and open tasks appear here.</p>}</div>;
      case 'portfolio': return <>
        <Chart3DView height={150} title="Leads per business" data={e.portfolio.slice(0, 6).map((b: any, i: number) => ({ label: b.name, value: b.leads, color: ['gold', 'cyan', 'blue', 'violet', 'ok', 'warn'][i] }))} />
        {(() => { const linked = e.portfolio.reduce((a: number, b: any) => a + b.leads, 0); const all = e.pipeline.reduce((a: number, p: any) => a + p.n, 0);
          return all > linked ? <p className="fine">{all - linked} lead(s) are not linked to a business yet — assign them in CRM to attribute them here.</p> : null; })()}
        <table className="table compact"><tbody>{e.portfolio.slice(0, 6).map((b: any) => <tr key={b.id}><td><b>{b.name}</b><br /><small className="muted">{b.vertical.replace(/_/g, ' ')}{!tenantId ? ` · ${b.tenant_name}` : ''}</small></td><td className="num">{b.leads}<small className="muted"> leads</small></td><td className="num">{b.leads_30d}<small className="muted"> 30d</small></td><td className="num">{b.agreements_completed}<small className="muted"> signed</small></td></tr>)}</tbody></table>
        {e.portfolio.length > 6 && <button className="link small" onClick={() => nav('/tenants')}>All {e.portfolio.length} businesses →</button>}</>;
      case 'activity': return <ol className="timeline" tabIndex={0} aria-label="Recent audit events">{e.activity.map((a: any) => <li key={a.seq}><span className="tl-dot" /><div><b>{a.action}</b><small>{a.actor_type}{a.target_type ? ` → ${a.target_type}` : ''} · #{a.seq}</small></div><time>{when(a.created_at)}</time></li>)}</ol>;
      case 'health': return o ? <div className="health-grid">
        <Health label="Database" ok={o.database.ok} value={`${o.database.latency_ms} ms`} />
        <Health label="Sun Studio gateway" ok={o.sunstudio.state === 'online' ? true : null} value={o.sunstudio.state} />
        <Health label="Backups" ok={o.backups.status === 'verified'} value={o.backups.status} />
        <Health label="BOSS server" ok value={`${o.boss_process.rss_mb} MB · up ${Math.round(o.boss_process.uptime_s / 60)} min`} />
        <Health label="Users / sessions" ok value={`${o.counts.users} / ${o.counts.active_sessions}`} />
        <Health label="Documents (encrypted)" ok value={`${o.counts.documents.n} · ${(o.counts.documents.bytes / 1048576).toFixed(1)} MB`} />
        <Health label="Workflows" ok={o.counts.workflows.failed ? false : true} value={`${o.counts.workflows.total} · ${o.counts.workflows.failed} failed`} />
        <Health label="AI tasks" ok value={`${o.counts.ai_tasks.total} · ${o.counts.ai_tasks.denied} denied`} /></div> : null;
      case 'events': return <div className="feed inline">{events.length === 0 && <p className="muted small">Waiting for real events (lead created, workflow, AI task, payment, security)…</p>}
        {events.slice(0, 8).map((ev) => <div key={ev.id} className="feed-item"><Badge tone={ev.type.startsWith('security') ? 'bad' : ev.type.startsWith('ai') ? 'blue' : 'cyan'}>{ev.type}</Badge><span>{summarize(ev)}</span><time>{when(ev.at)}</time></div>)}</div>;
    }
  };
  const move = (key: WidgetKey, to: WidgetKey) => { if (key === to) return; const order = layout.order.filter((x) => x !== key); order.splice(order.indexOf(to), 0, key); save({ ...layout, order }); };

  return (
    <div className="mc">
      <section className="mc-hero">
        <div className="mission-stage">
          <Globe nodes={nodes} config={scene.data ?? undefined} kinds={kinds} onSelect={setSel} />
          <div className="mission-overlay-top">
            <div className="hud-title"><span>MISSION CONTROL</span><small>{o?.scope === 'platform' ? 'All tenants · platform scope' : 'Tenant scope'} · live {e ? new Date(e.generated_at).toLocaleTimeString() : '…'}</small></div>
            <div className="layer-filters" role="group" aria-label="Visualization layers">
              {KINDS.map(({ k: kk, label }) => <label key={kk} className={`chip chip-${kk}`}><input type="checkbox" checked={kinds.includes(kk)} onChange={(ev) => setKinds((x) => (ev.target.checked ? [...x, kk] : x.filter((y) => y !== kk)))} />{label}</label>)}
            </div>
          </div>
          {sel && (
            <div className="context-panel">
              <div className="row between"><Badge tone="gold">{sel.kind}</Badge><button className="btn btn-ghost sm" aria-label="Close" onClick={() => setSel(null)}>×</button></div>
              <h3>{sel.label}</h3>
              {sel.sub && <p className="muted">{sel.sub}</p>}
              {sel.kind === 'business' && e && (() => { const b = e.portfolio.find((x: any) => x.name === sel.label); return b ? <div className="ctx-stats"><span><b>{b.leads}</b> leads</span><span><b>{b.leads_30d}</b> in {range} days</span><span><b>{b.agreements_completed}</b> signed</span></div> : null; })()}
              {sel.metric !== undefined && sel.kind !== 'business' && <p>{sel.metric} lead(s) recorded</p>}
              <button className="btn btn-gold" onClick={() => nav(sel.to)}>Open workspace</button>
            </div>
          )}
        </div>
        <aside className="mc-command">
          <ErrorNote error={ex.error ?? ov.error} />
          <div className="posture-card" role="button" tabIndex={0} onClick={() => nav('/sentinel')} onKeyDown={(ev) => ev.key === 'Enter' && nav('/sentinel')}>
            <div className="pc-head"><span>SENTINEL POSTURE</span><Badge tone={!e ? 'cyan' : e.posture.score >= 90 ? 'ok' : e.posture.score >= 60 ? 'warn' : 'bad'}>{!e ? '…' : e.posture.score >= 90 ? 'protected' : e.posture.score >= 60 ? 'attention' : 'at risk'}</Badge></div>
            <div className="pc-body">{e ? <PostureRing score={e.posture.score} passed={e.posture.passed} total={e.posture.total} /> : <div className="skeleton round" />}
              <ul className="controls">{e?.posture.controls.map((c: any) => <li key={c.key} className={c.ok === null ? 'na' : c.ok ? 'ok' : 'bad'} title={c.detail}><i />{c.label}</li>)}</ul></div>
          </div>
          <div className="kpi-grid">
            <Kpi label={`Revenue · ${range}d`} value={k ? money(k.revenue30) : '…'} spark={k?.inbound} color="#d4a73a" onClick={() => nav('/finance')} />
            <Kpi label={`New leads · ${range}d`} value={k?.created30 ?? '…'} hint={k?.convRate === null || !k ? 'no conversions yet' : `${k.convRate}% converted`} spark={k?.leads} color="#28e0ff" onClick={() => nav('/crm')} />
            <Kpi label="Open pipeline" value={k?.open ?? '…'} hint="new · contacted · qualified" onClick={() => nav('/crm')} />
            <Kpi label="Needs attention" value={e ? e.approvals.length + (e.bpo.breached ?? 0) : '…'} hint={e ? `${e.approvals.length} approvals · ${e.bpo.breached} SLA breaches` : ''} tone={e && (e.approvals.length || e.bpo.breached) ? 'warn' : undefined} onClick={() => nav('/approvals')} />
          </div>
          <div className="pulse-card">
            <header><span>PORTFOLIO PULSE</span><span>leads · {range} days</span></header>
            <ul className="pulse-list">{e?.portfolio.map((b: any) => { const max = Math.max(1, ...e.portfolio.map((x: any) => x.leads_30d));
              return <li key={b.id}><button onClick={() => nav(`/crm?business_id=${b.id}`)}><span>{b.name}</span><b>{b.leads_30d}</b><span className="pulse-bar"><i style={{ width: `${(b.leads_30d / max) * 100}%` }} /></span></button></li>; })}</ul>
          </div>
        </aside>
      </section>

      <div className="mc-toolbar">
        <h2>Executive overview</h2>
        <small className="muted">Every figure is computed live from {tenantId ? 'this tenant’s' : 'all tenants’'} records.</small>
        <div className="spacer" />
        <div className="seg" role="group" aria-label="Date range">{[7, 30, 90].map((d) => <button key={d} className={range === d ? 'active' : ''} aria-pressed={range === d} onClick={() => setRange(d)}>{d} days</button>)}</div>
        {customize && <>{layout.hidden.length > 0 && <select aria-label="Show hidden widget" value="" onChange={(ev) => save({ ...layout, hidden: layout.hidden.filter((h) => h !== ev.target.value) })}><option value="">Show hidden widget…</option>{layout.hidden.map((h) => <option key={h} value={h}>{TITLES[h]}</option>)}</select>}<button className="btn btn-ghost sm" onClick={reset}>Reset layout</button></>}
        <button className={`btn sm ${customize ? 'btn-gold' : ''}`} onClick={() => setCustomize(!customize)}>{customize ? 'Done' : 'Customize'}</button>
      </div>
      <section className={`bento ${customize ? 'editing' : ''}`}>
        {layout.order.filter((w) => !layout.hidden.includes(w)).map((w, i) => (
          <article key={w} className={`widget ${SPAN[w]} ${drag === w ? 'dragging' : ''}`} style={{ animationDelay: `${i * 45}ms` }} draggable={customize}
            onDragStart={() => setDrag(w)} onDragEnd={() => setDrag(null)} onDragOver={(ev) => { if (customize && drag) ev.preventDefault(); }} onDrop={() => drag && move(drag, w)}>
            <header><h3>{TITLES[w]}{(w === 'revenue' || w === 'leads') && ` · ${range} days`}</h3>{customize && <div className="w-tools">
              <button className="btn btn-ghost sm" aria-label={`Move ${TITLES[w]} earlier`} onClick={() => { const o2 = [...layout.order]; const j = o2.indexOf(w); if (j > 0) { [o2[j - 1], o2[j]] = [o2[j], o2[j - 1]]; save({ ...layout, order: o2 }); } }}>↑</button>
              <button className="btn btn-ghost sm" aria-label={`Move ${TITLES[w]} later`} onClick={() => { const o2 = [...layout.order]; const j = o2.indexOf(w); if (j < o2.length - 1) { [o2[j + 1], o2[j]] = [o2[j], o2[j + 1]]; save({ ...layout, order: o2 }); } }}>↓</button>
              <button className="btn btn-ghost sm" aria-label={`Hide ${TITLES[w]}`} onClick={() => save({ ...layout, hidden: [...layout.hidden, w] })}>Hide</button></div>}</header>
            <div className="w-body">{widget(w)}</div>
          </article>))}
      </section>
    </div>
  );
}

function Kpi({ label, value, hint, spark, color, tone, onClick }: { label: string; value: ReactNode; hint?: string; spark?: number[]; color?: string; tone?: string; onClick?: () => void }) {
  return <button className={`kpi ${tone ?? ''}`} onClick={onClick}><small>{label}</small><b>{value}</b>{hint && <span>{hint}</span>}{spark && <Sparkline values={spark} color={color} />}</button>;
}
function Health({ label, ok, value }: { label: string; ok: boolean | null; value: string }) {
  return <div className={`health ${ok === null ? 'na' : ok ? 'ok' : 'bad'}`}><i /><span>{label}</span><b>{value}</b></div>;
}
const summarize = (e: any) => Object.entries(e.payload ?? {}).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ');
