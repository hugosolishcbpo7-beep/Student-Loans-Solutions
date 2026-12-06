import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, when, download } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, PageHeader, Panel, statusTone, useLoad } from '../components/ui';
import { NewCase, caseTone } from './Cases';
import { AGREEMENT_LABEL, agreementTone } from '../agreementStatus';
import { useNavigate, Link } from 'react-router-dom';
import { useLayout, layoutFields, formatValue, CustomFieldsForm, CustomFieldsPanel, changedCustom, fieldErrors, type Layout } from '../components/CustomFields';

const STATUSES = ['new', 'contacted', 'qualified', 'converted', 'lost'];

export default function CRM() {
  const { can } = useApp();
  const [params] = useSearchParams();
  const [q, setQ] = useState(''); const [status, setStatus] = useState(''); const [business, setBusiness] = useState(params.get('business_id') ?? ''); const [tab, setTab] = useState<'leads' | 'accounts' | 'archived'>('leads'); const [owner, setOwner] = useState('');
  const me = useApp().me; const navTo = useNavigate();
  const structure = useLoad(() => api('/tenant/structure'));
  const camps = useLoad(() => api('/marketing/campaigns'));
  const leads = useLoad(() => api(`/crm/leads?${new URLSearchParams({ ...(q ? { q } : {}), ...(status ? { status } : {}), ...(business ? { business_id: business } : {}), ...(owner ? { owner: owner === 'me' ? me!.user.id : owner } : {}), ...(tab === 'archived' ? { archived: 'true' } : {}) })}`), [owner, tab, q, status, business]);
  const [open, setOpen] = useState<string | null>(params.get('lead'));
  useEffect(() => { const l = params.get('lead'); if (l) setOpen(l); }, [params]);
  const [creating, setCreating] = useState(false);
  const leadLayout = useLayout('leads');
  const cols = layoutFields(leadLayout).filter((f) => leadLayout?.list_columns?.includes(f.key));
  return (
    <div>
      <PageHeader glyph="crm" title="CRM" subtitle="Leads, prospects and customers — native records, tenant-isolated"
        actions={<>{can('crm.write') && <button className="btn btn-gold" onClick={() => setCreating(true)}>New lead</button>}<button className="btn" onClick={() => download('/crm/leads.csv', 'leads.csv')}>Export CSV</button></>} />
      <div className="tabs" role="tablist">{(['leads', 'accounts', 'archived'] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} className={`tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>{t === 'leads' ? 'Leads & contacts' : t === 'accounts' ? 'Accounts' : 'Archived leads'}</button>)}</div>
      {tab === 'accounts' ? <Accounts /> : <>
      <div className="toolbar">
        <input aria-label="Search leads" placeholder="Search name, email, company" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Owner filter" value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Any owner</option><option value="me">My leads</option><option value="none">Unowned</option></select>
        <select aria-label="Status filter" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
        <select aria-label="Business filter" value={business} onChange={(e) => setBusiness(e.target.value)}><option value="">All businesses</option>{structure.data?.businesses.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
      </div>
      {creating && <LeadForm layout={leadLayout} businesses={structure.data?.businesses ?? []} campaigns={camps.data ?? []} onDone={() => { setCreating(false); leads.reload(); }} />}
      <ErrorNote error={leads.error} />
      <Panel>
        {leads.data?.length === 0 ? <Empty>No leads yet. Create one, import a list, or capture leads through a published form.</Empty> : (
          <table className="table"><thead><tr><th>Name</th><th>Account / company</th><th>Email</th><th>Owner</th><th>Business</th><th>Source</th><th>Stage</th><th>Status</th><th>Agreement</th>{cols.map((c) => <th key={c.key}>{c.label}</th>)}<th>Created</th></tr></thead>
            <tbody>{leads.data?.map((l: any) => <tr key={l.id} onClick={() => setOpen(l.id)} onDoubleClick={() => navTo(`/crm/clients/${l.id}`)} title="Click for quick view · double-click to open the client file" className="clickable">
              <td>{l.first_name} {l.last_name}</td><td>{l.account_name ?? l.company}</td><td>{l.email}</td><td>{l.owner_name ?? <span className="muted">—</span>}</td><td>{l.business_name}</td><td>{l.source}{l.campaign_name && <small className="muted"> · {l.campaign_name}</small>}</td>
              <td><Badge tone="gold">{l.stage}</Badge></td><td><Badge tone={statusTone(l.status)}>{l.status}</Badge></td>
              <td>{l.agreement_status ? <Badge tone={agreementTone(l.agreement_status)}>{AGREEMENT_LABEL[l.agreement_status] ?? l.agreement_status}</Badge> : <span className="muted">—</span>}</td>{cols.map((c) => <td key={c.key}>{formatValue(c, l.custom?.[c.key])}</td>)}<td>{when(l.created_at)}</td></tr>)}</tbody></table>)}
      </Panel>
      </>}
      {open && <LeadDrawer id={open} onClose={() => { setOpen(null); leads.reload(); }} />}
    </div>
  );
}

function LeadForm({ layout, businesses, campaigns, onDone }: { layout: Layout | null; businesses: any[]; campaigns: any[]; onDone: () => void }) {
  const [custom, setCustom] = useState<Record<string, any>>({}); const [fieldErr, setFieldErr] = useState<Record<string, string>>();
  const [f, setF] = useState<any>({ first_name: '', last_name: '', email: '', phone: '', company: '', source: 'manual', business_id: '', campaign_id: '', consent_marketing: false });
  const [err, setErr] = useState<unknown>(null); const [dup, setDup] = useState<any>(null);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async (allow = false) => {
    setErr(null); setFieldErr(undefined);
    const body = { ...Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '')), ...(layout ? { custom: changedCustom(layout, {}, custom) } : {}) };
    try { await api(`/crm/leads${allow ? '?allow_duplicate=true' : ''}`, { body }); onDone(); }
    catch (e: any) { if (e.code === 'duplicate_lead') setDup(e.details); else if (e.code === 'validation_failed' && e.details && !Array.isArray(e.details)) setFieldErr(fieldErrors(e)); else setErr(e); }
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
        <Field label="Business"><select aria-label="Business" value={f.business_id} onChange={set('business_id')}><option value="">—</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label="Campaign"><select aria-label="Campaign" value={f.campaign_id} onChange={set('campaign_id')}><option value="">—</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <label className="check"><input type="checkbox" checked={f.consent_marketing} onChange={set('consent_marketing')} /> Marketing consent given</label>
      </div>
      {layout && <CustomFieldsForm layout={layout} value={custom} onChange={setCustom} errors={fieldErr} />}
      {dup && <div className="error-note">Possible duplicate: {dup.first_name} {dup.last_name}. <button className="btn sm" onClick={() => save(true)}>Create anyway</button></div>}
      <ErrorNote error={err} />
      <div className="row"><button className="btn btn-gold" onClick={() => save()}>Save lead</button><button className="btn btn-ghost" onClick={onDone}>Cancel</button></div>
    </Panel>
  );
}

function LeadDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useApp();
  const d = useLoad(() => api(`/crm/leads/${id}`), [id]); const leadLayout = useLayout('leads');
  const [note, setNote] = useState(''); const [err, setErr] = useState<unknown>(null);
  const patch = async (body: any) => { try { await api(`/crm/leads/${id}`, { method: 'PATCH', body }); d.reload(); } catch (e) { setErr(e); } };
  const addNote = async () => { if (!note) return; await api(`/crm/leads/${id}/activities`, { body: { kind: 'note', body: note } }).catch(setErr); setNote(''); d.reload(); };
  const l = d.data?.lead;
  return (
    <div className="drawer" role="dialog" aria-label="Lead details">
      <div className="row between"><h2>{l ? `${l.first_name} ${l.last_name}` : '…'}</h2><span className="row">{l && <Link className="btn btn-gold sm" to={`/crm/clients/${l.id}`}>Open client file</Link>}<button className="btn btn-ghost" onClick={onClose}>Close</button></span></div>
      {l && <>
        <p className="muted">{l.email} · {l.phone} · {l.company}</p>
        {can('crm.write') && <div className="row wrap">
          <select aria-label="Lead status" value={l.status} onChange={(e) => patch({ status: e.target.value })}>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
          <select aria-label="Lead stage" value={l.stage} onChange={(e) => patch({ stage: e.target.value })}>{['lead', 'prospect', 'customer'].map((s) => <option key={s}>{s}</option>)}</select>
        </div>}
        {can('crm.write') && <LeadOwnership lead={l} onChange={d.reload} onError={setErr} />}
        <CustomFieldsPanel layout={leadLayout} record={l} canEdit={can('crm.write')} save={(custom) => api(`/crm/leads/${id}`, { method: 'PATCH', body: { custom } }).then(d.reload)} />
        <LeadApplications leadId={l.id} />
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

function LeadOwnership({ lead, onChange, onError }: { lead: any; onChange: () => void; onError: (e: unknown) => void }) {
  const people = useLoad(() => api('/crm/assignees').catch(() => []));
  const accounts = useLoad(() => api('/crm/accounts').catch(() => []));
  const [confirming, setConfirming] = useState(false); const [reason, setReason] = useState('');
  const patch = async (body: any) => { try { await api(`/crm/leads/${lead.id}`, { method: 'PATCH', body }); onChange(); } catch (e) { onError(e); } };
  const archive = async (archived: boolean) => { try { await api(`/crm/leads/${lead.id}/archive`, { body: { archived, ...(reason ? { reason } : {}) } }); setConfirming(false); setReason(''); onChange(); } catch (e) { onError(e); } };
  return <div className="row wrap">
    <label className="field compact"><span>Owner</span><select aria-label="Owner" value={lead.owner_user_id ?? ''} onChange={(e) => patch({ owner_user_id: e.target.value || null })}><option value="">Unowned</option>{(people.data ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select></label>
    <label className="field compact"><span>Account</span><select aria-label="Account" value={lead.account_id ?? ''} onChange={(e) => patch({ account_id: e.target.value || null })}><option value="">No account</option>{(accounts.data ?? []).map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
    {lead.archived_at ? <button className="btn sm" onClick={() => archive(false)}>Restore from archive</button>
      : confirming ? <span className="row"><input placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} /><button className="btn sm btn-warn" onClick={() => archive(true)}>Confirm archive</button><button className="btn sm btn-ghost" onClick={() => setConfirming(false)}>Cancel</button></span>
      : <button className="btn sm btn-ghost" onClick={() => setConfirming(true)}>Archive lead</button>}
  </div>;
}

function LeadApplications({ leadId }: { leadId: string }) {
  const { can } = useApp(); const nav = useNavigate();
  const list = useLoad(() => (can('cases.read') ? api(`/cases?lead_id=${leadId}`) : Promise.resolve([])), [leadId]);
  const types = useLoad(() => (can('cases.write') ? api('/cases/types') : Promise.resolve([])));
  const [starting, setStarting] = useState(false);
  if (!can('cases.read')) return null;
  return <div className="note"><b>Applications</b>
    {(list.data ?? []).length === 0 ? <span className="muted small"> — none yet</span> : <ul>{list.data.map((c: any) => <li key={c.id}><button className="link" onClick={() => nav(`/cases?case=${c.id}`)}>{c.case_number}</button> {c.type_name} <Badge tone={caseTone(c.status)}>{c.status.replace(/_/g, ' ')}</Badge></li>)}</ul>}
    {can('cases.write') && (starting ? <NewCase types={types.data ?? []} leadId={leadId} onDone={(id) => { setStarting(false); list.reload(); if (id) nav(`/cases?case=${id}`); }} /> : <button className="btn sm" onClick={() => setStarting(true)}>Start application</button>)}
  </div>;
}

function Accounts() {
  const { can } = useApp();
  const [q, setQ] = useState(''); const [status, setStatus] = useState<'active' | 'archived'>('active');
  const list = useLoad(() => api(`/crm/accounts?${new URLSearchParams({ status, ...(q ? { q } : {}) })}`), [q, status]);
  const [open, setOpen] = useState<string | null>(null); const [form, setForm] = useState<any>(null); const [err, setErr] = useState<unknown>(null);
  const layout = useLayout('accounts'); const [custom, setCustom] = useState<Record<string, any>>({}); const [fieldErr, setFieldErr] = useState<Record<string, string>>();
  return <>
    <div className="toolbar"><input aria-label="Search accounts" placeholder="Search accounts" value={q} onChange={(e) => setQ(e.target.value)} />
      <select aria-label="Account status" value={status} onChange={(e) => setStatus(e.target.value as any)}><option value="active">Active</option><option value="archived">Archived</option></select>
      {can('crm.write') && <button className="btn btn-gold" onClick={() => { setForm({ name: '', industry: '', website: '', phone: '' }); setCustom({}); setFieldErr(undefined); }}>New account</button>}</div>
    {form && <Panel title="New account"><div className="row wrap">{(['name', 'industry', 'website', 'phone'] as const).map((k) => <label key={k} className="field"><span>{k[0].toUpperCase() + k.slice(1)}{k === 'name' && ' *'}</span><input value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /></label>)}</div>
      {layout && <CustomFieldsForm layout={layout} value={custom} onChange={setCustom} errors={fieldErr} />}
      <ErrorNote error={err} /><div className="row"><button className="btn btn-gold" disabled={form.name.trim().length < 2} onClick={async () => { setErr(null); setFieldErr(undefined); try { await api('/crm/accounts', { body: { ...Object.fromEntries(Object.entries(form).filter(([, v]) => v !== '')), ...(layout ? { custom: changedCustom(layout, {}, custom) } : {}) } }); setForm(null); list.reload(); } catch (e: any) { if (e.code === 'validation_failed' && e.details && !Array.isArray(e.details)) setFieldErr(fieldErrors(e)); else setErr(e); } }}>Save account</button><button className="btn btn-ghost" onClick={() => setForm(null)}>Cancel</button></div></Panel>}
    <Panel>{list.data?.length === 0 ? <Empty>No {status} accounts.</Empty> :
      <table className="table"><thead><tr><th>Account</th><th>Industry</th><th>Owner</th><th>Contacts</th><th>Applications</th></tr></thead>
        <tbody>{list.data?.map((a: any) => <tr key={a.id} className="clickable" onClick={() => setOpen(a.id)}><td><b>{a.name}</b><br /><small className="muted">{a.website}</small></td><td>{a.industry}</td><td>{a.owner_name ?? '—'}</td><td>{a.contacts}</td><td>{a.cases}</td></tr>)}</tbody></table>}</Panel>
    {open && <AccountDrawer id={open} onClose={() => { setOpen(null); list.reload(); }} />}
  </>;
}

function AccountDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useApp(); const nav = useNavigate();
  const d = useLoad(() => api(`/crm/accounts/${id}`), [id]); const layout = useLayout('accounts'); const people = useLoad(() => api('/crm/assignees').catch(() => []));
  const [edit, setEdit] = useState<any>(null); const [err, setErr] = useState<unknown>(null); const [msg, setMsg] = useState('');
  useEffect(() => { if (d.data) setEdit({ name: d.data.account.name, industry: d.data.account.industry ?? '', website: d.data.account.website ?? '', phone: d.data.account.phone ?? '', notes: d.data.account.notes ?? '', owner_user_id: d.data.account.owner_user_id ?? '' }); }, [d.data]);
  const save = async (body: any, ok: string) => { setErr(null); setMsg(''); try { await api(`/crm/accounts/${id}`, { method: 'PATCH', body }); setMsg(ok); d.reload(); } catch (e) { setErr(e); } };
  if (!d.data || !edit) return <div className="drawer" role="dialog" aria-label="Account"><p className="muted">Loading…</p></div>;
  const a = d.data.account;
  return <div className="drawer" role="dialog" aria-label={`Account ${a.name}`}>
    <div className="row between"><h2>{a.name} {a.status === 'archived' && <Badge tone="muted">archived</Badge>}</h2><button className="btn btn-ghost" onClick={onClose}>Close</button></div>
    {msg && <p className="ok-text" role="status">{msg}</p>}<ErrorNote error={err} />
    <div className="stack">{(['name', 'industry', 'website', 'phone'] as const).map((k) => <label key={k} className="field"><span>{k[0].toUpperCase() + k.slice(1)}</span><input disabled={!can('crm.write')} value={edit[k]} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></label>)}
      <label className="field"><span>Owner</span><select aria-label="Owner" disabled={!can('crm.write')} value={edit.owner_user_id} onChange={(e) => setEdit({ ...edit, owner_user_id: e.target.value })}><option value="">Unowned</option>{(people.data ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select></label>
      <label className="field"><span>Notes</span><textarea rows={3} disabled={!can('crm.write')} value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></label></div>
    {can('crm.write') && <div className="row"><button className="btn btn-gold" onClick={() => save({ ...edit, owner_user_id: edit.owner_user_id || null, industry: edit.industry || null, website: edit.website || null, phone: edit.phone || null, notes: edit.notes || null }, 'Account saved')}>Save</button>
      <button className="btn btn-ghost" onClick={() => save({ status: a.status === 'archived' ? 'active' : 'archived' }, a.status === 'archived' ? 'Account restored' : 'Account archived')}>{a.status === 'archived' ? 'Restore account' : 'Archive account'}</button></div>}
    <CustomFieldsPanel layout={layout} record={a} canEdit={can('crm.write')} save={(custom) => api(`/crm/accounts/${id}`, { method: 'PATCH', body: { custom } }).then(d.reload)} />
    <h4>Contacts</h4>{d.data.contacts.length === 0 ? <p className="muted small">No contacts linked. Link a lead to this account from the lead.</p> : <ul>{d.data.contacts.map((c: any) => <li key={c.id}><button className="link" onClick={() => nav(`/crm?lead=${c.id}`)}>{c.first_name} {c.last_name}</button> <small className="muted">{c.email}</small></li>)}</ul>}
    <h4>Applications</h4>{d.data.cases.length === 0 ? <p className="muted small">None.</p> : <ul>{d.data.cases.map((c: any) => <li key={c.id}><button className="link" onClick={() => nav(`/cases?case=${c.id}`)}>{c.case_number}</button> {c.title} <Badge tone={caseTone(c.status)}>{c.status}</Badge></li>)}</ul>}
  </div>;
}
