import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, money, when } from '../api';
import { useApp } from '../state';
import { Globe } from '../components/Globe';
import { Badge, Stat, statusTone, useLoad, ErrorNote } from '../components/ui';
import type { NetNode } from '../three/CommandScene';

const KINDS: { k: NetNode['kind']; label: string }[] = [{ k: 'tenant', label: 'Tenants' }, { k: 'business', label: 'Businesses' }, { k: 'agent', label: 'Sun Studio agents' }, { k: 'service', label: 'Services' }];

export default function MissionControl() {
  const nav = useNavigate();
  const { events, tenantId } = useApp();
  const ov = useLoad(() => api('/mission/overview'), [tenantId]);
  const net = useLoad(() => api('/mission/network'), [tenantId]);
  const scene = useLoad(() => api('/designer/effective/scene/command_center').then((r) => r.effective), [tenantId]);
  const [kinds, setKinds] = useState<NetNode['kind'][]>(KINDS.map((x) => x.k));
  const [sel, setSel] = useState<NetNode | null>(null);
  useEffect(() => { const t = setInterval(ov.reload, 15000); return () => clearInterval(t); }, [tenantId]);  
  const nodes = useMemo(() => net.data?.nodes ?? [], [net.data]);
  const c = ov.data?.counts;

  return (
    <div className="mission">
      <div className="mission-stage">
        <Globe nodes={nodes} config={scene.data ?? undefined} kinds={kinds} onSelect={setSel} />
        <div className="mission-overlay-top">
          <div className="hud-title"><span>MISSION CONTROL</span><small>{ov.data?.scope === 'platform' ? 'All tenants · platform scope' : 'Tenant scope'} · updated {ov.data ? new Date(ov.data.generated_at).toLocaleTimeString() : '…'}</small></div>
          <div className="layer-filters" role="group" aria-label="Visualization layers">
            {KINDS.map(({ k, label }) => <label key={k} className={`chip chip-${k}`}><input type="checkbox" checked={kinds.includes(k)} onChange={(e) => setKinds((x) => (e.target.checked ? [...x, k] : x.filter((y) => y !== k)))} />{label}</label>)}
          </div>
        </div>
        {sel && (
          <div className="context-panel">
            <div className="row between"><Badge tone="gold">{sel.kind}</Badge><button className="btn btn-ghost sm" onClick={() => setSel(null)}>×</button></div>
            <h3>{sel.label}</h3>
            {sel.sub && <p className="muted">{sel.sub}</p>}
            {sel.metric !== undefined && <p>{sel.metric} lead(s) recorded</p>}
            <button className="btn btn-gold" onClick={() => nav(sel.to)}>Open</button>
          </div>
        )}
      </div>
      <div className="mission-side">
        <ErrorNote error={ov.error} />
        {c && <>
          <div className="stat-grid">
            <Stat label="Database" value={<Badge tone={ov.data.database.ok ? 'ok' : 'bad'}>{ov.data.database.ok ? 'healthy' : 'down'}</Badge>} hint={`${ov.data.database.latency_ms} ms`} />
            <Stat label="Sun Studio" value={<Badge tone={statusTone(ov.data.sunstudio.state)}>{ov.data.sunstudio.state}</Badge>} hint={ov.data.sunstudio.state !== 'online' ? 'AI optional; BOSS operating' : 'gateway reachable'} />
            <Stat label="Active tenants" value={c.tenants} />
            <Stat label="Businesses" value={c.businesses} />
            <Stat label="Users" value={c.users} hint={`${c.active_sessions} active sessions`} />
            <Stat label="Leads" value={c.leads.total} hint={`${c.leads.last_24h} in 24h · ${c.leads.converted} converted`} />
            <Stat label="Open tasks" value={c.tasks_open} />
            <Stat label="Pending approvals" value={c.approvals_pending} tone={c.approvals_pending ? 'warn' : undefined} />
            <Stat label="Workflows" value={c.workflows.total} hint={`${c.workflows.failed} failed · ${c.workflows.waiting} waiting`} />
            <Stat label="AI tasks" value={c.ai_tasks.total} hint={`${c.ai_tasks.succeeded} ok · ${c.ai_tasks.in_flight} in flight · ${c.ai_tasks.denied} denied`} />
            <Stat label="Security (24h)" value={c.security.critical_24h} hint={`critical · ${c.security.warning_24h} warnings`} tone={c.security.critical_24h ? 'bad' : undefined} />
            <Stat label="Settled inbound" value={money(c.finance.settled_inbound_minor)} hint={`${c.finance.payments} payment records (internal)`} />
            <Stat label="Documents" value={c.documents.n} hint={`${(c.documents.bytes / 1024).toFixed(1)} KB encrypted`} />
            <Stat label="Audit entries" value={c.audit_entries} hint={`${c.published_configs} published configs`} />
            <Stat label="Backups" value={<Badge tone={ov.data.backups.status === 'verified' ? 'ok' : ov.data.backups.status === 'unverified' || ov.data.backups.status === 'running' ? 'warn' : 'bad'}>{ov.data.backups.status}</Badge>} hint={ov.data.backups.last_at ? `last ${new Date(ov.data.backups.last_at).toLocaleString()}` : ov.data.backups.interval_hours ? `every ${ov.data.backups.interval_hours} h` : 'scheduler off'} />
            <Stat label="BOSS server" value={`${ov.data.boss_process.rss_mb} MB`} hint={`up ${Math.round(ov.data.boss_process.uptime_s / 60)} min`} />
          </div>
        </>}
        <div className="feed">
          <h4>Live system events</h4>
          {events.length === 0 && <p className="muted small">Waiting for real events (lead created, workflow, AI task, payment, security)…</p>}
          {events.map((e) => <div key={e.id} className="feed-item"><Badge tone={e.type.startsWith('security') ? 'bad' : e.type.startsWith('ai') ? 'blue' : 'cyan'}>{e.type}</Badge><span>{summarize(e)}</span><time>{when(e.at)}</time></div>)}
        </div>
      </div>
    </div>
  );
}
const summarize = (e: any) => Object.entries(e.payload ?? {}).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ');
