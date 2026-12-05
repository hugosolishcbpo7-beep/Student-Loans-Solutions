import { useState } from 'react';
import { api, when } from '../api';
import { useApp } from '../state';
import { Empty, ErrorNote, Field, PageHeader, Panel, useLoad } from '../components/ui';

export default function Marketing() {
  const { can } = useApp();
  const camps = useLoad(() => api('/marketing/campaigns'));
  const att = useLoad(() => api('/marketing/attribution'));
  const structure = useLoad(() => api('/tenant/structure'));
  const [f, setF] = useState({ name: '', channel: 'email', business_id: '' }); const [err, setErr] = useState<unknown>(null);
  const create = async () => { try { await api('/marketing/campaigns', { body: { ...f, business_id: f.business_id || undefined } }); setF({ ...f, name: '' }); camps.reload(); } catch (e) { setErr(e); } };
  const max = Math.max(1, ...(att.data ?? []).map((a: any) => a.leads));
  return (
    <div>
      <PageHeader glyph="network" title="Marketing & Lead Generation" subtitle="Campaigns, sources and conversion — computed from stored leads" />
      <div className="grid-2">
        <Panel title="Attribution by source">
          {att.data?.length === 0 && <Empty>No leads recorded yet.</Empty>}
          <div className="bars">{att.data?.map((a: any) => (
            <div key={a.source} className="bar-row"><span className="bar-label">{a.source}</span>
              <div className="bar-track"><div className="bar" style={{ width: `${(a.leads / max) * 100}%` }} /><div className="bar bar-conv" style={{ width: `${(a.converted / max) * 100}%` }} /></div>
              <span className="bar-val">{a.leads} · {a.converted} conv · {a.conversion_pct ?? 0}%</span></div>))}</div>
          <p className="muted small">Gold = leads, cyan = converted.</p>
        </Panel>
        <Panel title="Campaigns">
          {can('marketing.write') && <div className="row wrap">
            <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="Channel"><select aria-label="Channel" value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>{['email', 'sms', 'social', 'paid_search', 'referral', 'partner', 'event'].map((c) => <option key={c}>{c}</option>)}</select></Field>
            <Field label="Business"><select aria-label="Business" value={f.business_id} onChange={(e) => setF({ ...f, business_id: e.target.value })}><option value="">—</option>{structure.data?.businesses.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
            <button className="btn btn-gold" onClick={create} disabled={!f.name}>Create</button>
          </div>}
          <ErrorNote error={err} />
          <table className="table"><thead><tr><th>Campaign</th><th>Channel</th><th>Business</th><th>Leads</th><th>Converted</th><th>Created</th></tr></thead>
            <tbody>{camps.data?.map((c: any) => <tr key={c.id}><td>{c.name}</td><td>{c.channel}</td><td>{c.business_name}</td><td>{c.leads}</td><td>{c.converted}</td><td>{when(c.created_at)}</td></tr>)}</tbody></table>
        </Panel>
      </div>
    </div>
  );
}
