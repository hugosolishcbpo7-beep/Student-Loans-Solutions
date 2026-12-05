import { useState } from 'react';
import { api, when } from '../api';
import { useApp } from '../state';
import { Badge, Chart3DView, Empty, ErrorNote, PageHeader, Panel, Stat, useLoad } from '../components/ui';

export const itemTone = (s: string): any => ({ new: 'cyan', assigned: 'blue', in_progress: 'warn', escalated: 'bad', resolved: 'ok' }[s] ?? 'muted');

export function ClientReport({ r }: { r: any }) {
  return <><Chart3DView title="Work item status" height={150} data={[{ label: 'Open', value: r.open, color: 'cyan' }, { label: 'Escalated', value: r.escalated, color: 'warn' }, { label: 'Breached', value: r.open_breached, color: 'bad' }, { label: 'Resolved', value: r.resolved, color: 'ok' }, { label: 'Within SLA', value: r.resolved_within_sla, color: 'gold' }]} />
  <div className="stat-grid wide">
    <Stat label="Items" value={r.total} hint={`${r.open} open · ${r.escalated} escalated`} />
    <Stat label="SLA compliance" value={r.sla_compliance_pct === null ? '—' : `${r.sla_compliance_pct}%`} hint={`${r.resolved_within_sla}/${r.resolved} resolved within SLA`} tone={r.open_breached ? 'warn' : undefined} />
    <Stat label="Open & breached" value={r.open_breached} tone={r.open_breached ? 'bad' : undefined} />
    <Stat label="Avg resolution" value={r.avg_resolution_minutes === null ? '—' : `${r.avg_resolution_minutes} min`} />
    <Stat label="QA average" value={r.qa.avg_score ?? '—'} hint={`${r.qa.evaluations} evaluations`} />
  </div></>;
}

export default function BPO() {
  const { can } = useApp();
  const clients = useLoad(() => api('/bpo/clients'));
  const queues = useLoad(() => api('/bpo/queues'));
  const employees = useLoad(() => api('/workforce/employees').catch(() => []));
  const [queue, setQueue] = useState<string>('');
  const items = useLoad(() => api(`/bpo/items${queue ? `?queue_id=${queue}` : ''}`), [queue]);
  const [report, setReport] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [nc, setNc] = useState({ name: '', default_sla_minutes: 60 }); const [nq, setNq] = useState({ client_id: '', name: '', sla_minutes: '' }); const [ni, setNi] = useState({ subject: '', contact_name: '', priority: 3 });
  const run = async (fn: () => Promise<unknown>, after: () => void) => { setErr(null); try { await fn(); after(); } catch (e) { setErr(e); } };
  const reloadAll = () => { clients.reload(); queues.reload(); items.reload(); };
  return (
    <div>
      <PageHeader glyph="bpo" title="BPO Operations" subtitle="Clients, campaigns, SLA work queues, assignment and client reporting" />
      <ErrorNote error={err} />
      <div className="grid-2">
        <Panel title="Clients">
          {clients.data?.length === 0 && <Empty>No BPO clients yet.</Empty>}
          <table className="table compact"><tbody>{clients.data?.map((c: any) => <tr key={c.id}><td><b>{c.name}</b><br /><small className="muted">SLA {c.default_sla_minutes} min</small></td><td>{c.queues} queues</td><td>{c.open_items} open</td>
            <td><button className="btn sm" onClick={() => run(async () => setReport(await api(`/bpo/clients/${c.id}/report`)), () => {})}>Report</button></td></tr>)}</tbody></table>
          {can('bpo.manage') && <div className="row wrap"><input placeholder="Client name" value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} /><input type="number" min={1} style={{ width: 90 }} value={nc.default_sla_minutes} onChange={(e) => setNc({ ...nc, default_sla_minutes: Number(e.target.value) })} aria-label="Default SLA minutes" />
            <button className="btn btn-gold" disabled={!nc.name} onClick={() => run(() => api('/bpo/clients', { body: nc }), () => { setNc({ ...nc, name: '' }); reloadAll(); })}>Add client</button></div>}
        </Panel>
        <Panel title="Work queues">
          <table className="table compact"><thead><tr><th>Queue</th><th>Client</th><th>SLA</th><th>Waiting</th><th>Open</th><th>Breached</th></tr></thead>
            <tbody>{queues.data?.map((q: any) => <tr key={q.id} className={`clickable ${queue === q.id ? 'selected' : ''}`} onClick={() => setQueue(q.id)}><td>{q.name}</td><td>{q.client_name}</td><td>{q.sla_minutes}m</td><td>{q.waiting}</td><td>{q.open}</td><td>{q.breached ? <Badge tone="bad">{q.breached}</Badge> : 0}</td></tr>)}</tbody></table>
          {can('bpo.manage') && <div className="row wrap"><select aria-label="Client" value={nq.client_id} onChange={(e) => setNq({ ...nq, client_id: e.target.value })}><option value="">Client…</option>{clients.data?.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            <input placeholder="Queue name" value={nq.name} onChange={(e) => setNq({ ...nq, name: e.target.value })} /><input placeholder="SLA min" style={{ width: 80 }} value={nq.sla_minutes} onChange={(e) => setNq({ ...nq, sla_minutes: e.target.value })} />
            <button className="btn btn-gold" disabled={!nq.client_id || !nq.name} onClick={() => run(() => api('/bpo/queues', { body: { client_id: nq.client_id, name: nq.name, sla_minutes: nq.sla_minutes ? Number(nq.sla_minutes) : undefined } }), () => { setNq({ ...nq, name: '' }); reloadAll(); })}>Add queue</button></div>}
        </Panel>
      </div>
      {report && <Panel title={`Client report — ${report.client.name}`} actions={<button className="btn btn-ghost sm" onClick={() => setReport(null)}>Close</button>}><ClientReport r={report} />
        <small className="muted">Dispositions: {report.by_disposition.map((d: any) => `${d.disposition} ${d.n}`).join(' · ') || '—'} · generated {when(report.generated_at)}</small></Panel>}
      <Panel title={`Items${queue ? ` — ${queues.data?.find((q: any) => q.id === queue)?.name}` : ' (all queues)'}`} actions={queue && <button className="btn btn-ghost sm" onClick={() => setQueue('')}>All queues</button>}>
        {queue && can('bpo.work') && <div className="row wrap"><input placeholder="Subject" value={ni.subject} onChange={(e) => setNi({ ...ni, subject: e.target.value })} /><input placeholder="Contact" value={ni.contact_name} onChange={(e) => setNi({ ...ni, contact_name: e.target.value })} />
          <select aria-label="Priority" value={ni.priority} onChange={(e) => setNi({ ...ni, priority: Number(e.target.value) })}>{[1, 2, 3, 4, 5].map((p) => <option key={p} value={p}>P{p}</option>)}</select>
          <button className="btn btn-gold" disabled={!ni.subject} onClick={() => run(() => api(`/bpo/queues/${queue}/items`, { body: { ...ni, contact_name: ni.contact_name || undefined } }), () => { setNi({ ...ni, subject: '' }); reloadAll(); })}>Add item</button></div>}
        {items.data?.length === 0 ? <Empty>No items.</Empty> : <table className="table"><thead><tr><th>P</th><th>Subject</th><th>Client / queue</th><th>Status</th><th>Assignee</th><th>Due</th><th /></tr></thead>
          <tbody>{items.data?.map((i: any) => <tr key={i.id}><td>P{i.priority}</td><td>{i.subject}<br /><small className="muted">{i.contact_name}</small></td><td>{i.client_name}<br /><small className="muted">{i.queue_name}</small></td>
            <td><Badge tone={itemTone(i.status)}>{i.status}</Badge>{i.sla_breached && <Badge tone="bad">SLA</Badge>}</td><td>{i.assignee_name ?? '—'}</td><td>{when(i.due_at)}</td>
            <td>{can('bpo.manage') && i.status !== 'resolved' && <select aria-label="Assign to agent" value="" onChange={(e) => e.target.value && run(() => api(`/bpo/items/${i.id}/assign`, { body: { employee_id: e.target.value } }), reloadAll)}><option value="">Assign…</option>{(employees.data ?? []).map((e: any) => <option key={e.id} value={e.id}>{e.full_name}</option>)}</select>}</td></tr>)}</tbody></table>}
      </Panel>
    </div>
  );
}
