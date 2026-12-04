import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, when, download } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, PageHeader, Panel, statusTone, useLoad } from '../components/ui';

const STATUSES = ['new', 'contacted', 'qualified', 'converted', 'lost'];

export default function CRM() {
  const { can } = useApp();
  const [params] = useSearchParams();
  const [q, setQ] = useState(''); const [status, setStatus] = useState(''); const [business, setBusiness] = useState(params.get('business_id') ?? '');
  const structure = useLoad(() => api('/tenant/structure'));
  const camps = useLoad(() => api('/marketing/campaigns'));
  const leads = useLoad(() => api(`/crm/leads?${new URLSearchParams({ ...(q ? { q } : {}), ...(status ? { status } : {}), ...(business ? { business_id: business } : {}) })}`), [q, status, business]);
  const [open, setOpen] = useState<string | null>(params.get('lead'));
  useEffect(() => { const l = params.get('lead'); if (l) setOpen(l); }, [params]);
  const [creating, setCreating] = useState(false);
  return (
    <div>
      <PageHeader glyph="crm" title="CRM" subtitle="Leads, prospects and customers — native records, tenant-isolated"
        actions={<>{can('crm.write') && <button className="btn btn-gold" onClick={() => setCreating(true)}>New lead</button>}<button className="btn" onClick={() => download('/crm/leads.csv', 'leads.csv')}>Export CSV</button></>} />
      <div className="toolbar">
        <input placeholder="Search name, email, company" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
        <select value={business} onChange={(e) => setBusiness(e.target.value)}><option value="">All businesses</option>{structure.data?.businesses.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
      </div>
      {creating && <LeadForm businesses={structure.data?.businesses ?? []} campaigns={camps.data ?? []} onDone={() => { setCreating(false); leads.reload(); }} />}
      <ErrorNote error={leads.error} />
      <Panel>
        {leads.data?.length === 0 ? <Empty>No leads yet. Create one, import a list, or capture leads through a published form.</Empty> : (
          <table className="table"><thead><tr><th>Name</th><th>Company</th><th>Email</th><th>Business</th><th>Source</th><th>Stage</th><th>Status</th><th>Created</th></tr></thead>
            <tbody>{leads.data?.map((l: any) => <tr key={l.id} onClick={() => setOpen(l.id)} className="clickable">
              <td>{l.first_name} {l.last_name}</td><td>{l.company}</td><td>{l.email}</td><td>{l.business_name}</td><td>{l.source}{l.campaign_name && <small className="muted"> · {l.campaign_name}</small>}</td>
              <td><Badge tone="gold">{l.stage}</Badge></td><td><Badge tone={statusTone(l.status)}>{l.status}</Badge></td><td>{when(l.created_at)}</td></tr>)}</tbody></table>)}
      </Panel>
      {open && <LeadDrawer id={open} onClose={() => { setOpen(null); leads.reload(); }} />}
    </div>
  );
}

function LeadForm({ businesses, campaigns, onDone }: { businesses: any[]; campaigns: any[]; onDone: () => void }) {
  const [f, setF] = useState<any>({ first_name: '', last_name: '', email: '', phone: '', company: '', source: 'manual', business_id: '', campaign_id: '', consent_marketing: false });
  const [err, setErr] = useState<unknown>(null); const [dup, setDup] = useState<any>(null);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async (allow = false) => {
    setErr(null);
    const body = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== ''));
    try { await api(`/crm/leads${allow ? '?allow_duplicate=true' : ''}`, { body }); onDone(); }
    catch (e: any) { if (e.code === 'duplicate_lead') setDup(e.details); else setErr(e); }
  };
  return (
    <Panel title="New lead">
      <div className="form-grid">
        <Field label="First name *"><input value={f.first_name} onChange={set('first_name')} /></Field>
        <Field label="Last name"><input value={f.last_name} onChange={set('last_name')} /></Field>
        <Field label="Email"><input type="email" value={f.email} onChange={set('email')} /></Field>
        <Field label="Phone"><input value={f.phone} onChange={set('phone')} /></Field>
        <Field label="Company"><input value={f.company} onChange={set('company')} /></Field>
        <Field label="Source"><input value={f.source} onChange={set('source')} /></Field>
        <Field label="Business"><select value={f.business_id} onChange={set('business_id')}><option value="">—</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label="Campaign"><select value={f.campaign_id} onChange={set('campaign_id')}><option value="">—</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <label className="check"><input type="checkbox" checked={f.consent_marketing} onChange={set('consent_marketing')} /> Marketing consent given</label>
      </div>
      {dup && <div className="error-note">Possible duplicate: {dup.first_name} {dup.last_name}. <button className="btn sm" onClick={() => save(true)}>Create anyway</button></div>}
      <ErrorNote error={err} />
      <div className="row"><button className="btn btn-gold" onClick={() => save()}>Save lead</button><button className="btn btn-ghost" onClick={onDone}>Cancel</button></div>
    </Panel>
  );
}

function LeadDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useApp();
  const d = useLoad(() => api(`/crm/leads/${id}`), [id]);
  const [note, setNote] = useState(''); const [err, setErr] = useState<unknown>(null);
  const patch = async (body: any) => { try { await api(`/crm/leads/${id}`, { method: 'PATCH', body }); d.reload(); } catch (e) { setErr(e); } };
  const addNote = async () => { if (!note) return; await api(`/crm/leads/${id}/activities`, { body: { kind: 'note', body: note } }).catch(setErr); setNote(''); d.reload(); };
  const l = d.data?.lead;
  return (
    <div className="drawer" role="dialog" aria-label="Lead details">
      <div className="row between"><h2>{l ? `${l.first_name} ${l.last_name}` : '…'}</h2><button className="btn btn-ghost" onClick={onClose}>Close</button></div>
      {l && <>
        <p className="muted">{l.email} · {l.phone} · {l.company}</p>
        {can('crm.write') && <div className="row wrap">
          <select value={l.status} onChange={(e) => patch({ status: e.target.value })}>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
          <select value={l.stage} onChange={(e) => patch({ stage: e.target.value })}>{['lead', 'prospect', 'customer'].map((s) => <option key={s}>{s}</option>)}</select>
        </div>}
        {can('portal.manage') && l.email && <PortalInvite leadId={l.id} />}
        <ErrorNote error={err} />
        {can('crm.write') && <div className="row"><input placeholder="Add a note" value={note} onChange={(e) => setNote(e.target.value)} /><button className="btn" onClick={addNote}>Add</button></div>}
        <h4>Activity</h4>
        <ul className="timeline">{d.data.activities.map((a: any) => <li key={a.id}><Badge>{a.kind}</Badge> {a.body}<time>{when(a.created_at)}</time></li>)}</ul>
        <h4>Tasks</h4>
        {d.data.tasks.length ? <ul>{d.data.tasks.map((t: any) => <li key={t.id}>{t.title} <Badge tone={statusTone(t.status)}>{t.status}</Badge></li>)}</ul> : <p className="muted">None</p>}
      </>}
    </div>
  );
}

function PortalInvite({ leadId }: { leadId: string }) {
  const [r, setR] = useState<any>(null); const [err, setErr] = useState<unknown>(null);
  return <div className="note"><button className="btn sm" onClick={async () => { setErr(null); try { setR(await api('/portal/invites', { body: { lead_id: leadId } })); } catch (e) { setErr(e); } }}>Invite to client portal</button>
    {r && <><br /><small>One-time activation link (expires in {r.expires_in_hours} h; email delivery {r.delivery === 'held_local' ? 'disabled — held in the local outbox' : r.delivery}):</small><code className="selectable">{r.activation_link}</code></>}<ErrorNote error={err} /></div>;
}
