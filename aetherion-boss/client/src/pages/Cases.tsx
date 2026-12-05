import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, download, when } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, PageHeader, Panel, useLoad } from '../components/ui';

const STATUSES = ['draft', 'submitted', 'in_review', 'pending_documents', 'approved', 'declined', 'withdrawn', 'closed'];
export const caseTone = (s: string) => (s === 'approved' ? 'ok' : s === 'declined' || s === 'withdrawn' ? 'bad' : s === 'pending_documents' ? 'warn' : s === 'closed' ? 'muted' : s === 'draft' ? 'gold' : 'cyan');
const label = (s: string) => s.replace(/_/g, ' ');

export default function Cases() {
  const { can } = useApp(); const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState(''); const [type, setType] = useState(''); const [assignee, setAssignee] = useState(''); const [q, setQ] = useState('');
  const types = useLoad(() => api('/cases/types'));
  const list = useLoad(() => api(`/cases?${new URLSearchParams({ ...(status ? { status } : {}), ...(type ? { type } : {}), ...(assignee ? { assignee } : {}), ...(q ? { q } : {}) })}`), [status, type, assignee, q]);
  const [creating, setCreating] = useState(false); const [forms, setForms] = useState(false);
  const open = params.get('case');
  return (
    <div>
      <PageHeader glyph="agreement" title="Applications & Cases" subtitle="Validated applications, enforced workflow, four-eyes decisions and a complete history"
        actions={<>{can('tenant.manage') && <button className="btn" aria-pressed={forms} onClick={() => setForms(!forms)}>Manage application forms</button>}{can('cases.write') && <button className="btn btn-gold" onClick={() => setCreating(true)}>New application</button>}</>} />
      {forms && <FormsManager types={types.data ?? []} onChange={types.reload} />}
      <div className="toolbar">
        <input aria-label="Search cases" placeholder="Search number, title or applicant" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Status filter" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
        <select aria-label="Type filter" value={type} onChange={(e) => setType(e.target.value)}><option value="">All application types</option>{types.data?.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        <select aria-label="Assignee filter" value={assignee} onChange={(e) => setAssignee(e.target.value)}><option value="">Anyone</option><option value="me">Assigned to me</option><option value="none">Unassigned</option></select>
      </div>
      {creating && <NewCase types={types.data ?? []} onDone={(id) => { setCreating(false); list.reload(); if (id) setParams({ case: id }); }} />}
      <ErrorNote error={list.error} />
      <Panel>
        {list.data?.length === 0 ? <Empty>No applications match. Start one with “New application” or from a CRM lead.</Empty> :
          <table className="table"><thead><tr><th>Number</th><th>Application</th><th>Applicant</th><th>Status</th><th>Priority</th><th>Assignee</th><th>Updated</th></tr></thead>
            <tbody>{list.data?.map((c: any) => <tr key={c.id} className="clickable" onClick={() => setParams({ case: c.id })}>
              <td><code>{c.case_number}</code></td><td>{c.title}<br /><small className="muted">{c.type_name}{c.business_name ? ` · ${c.business_name}` : ''}</small></td><td>{c.lead_name ?? '—'}</td>
              <td><Badge tone={caseTone(c.status)}>{label(c.status)}</Badge>{c.decision_pending && <Badge tone="warn">decision pending</Badge>}</td><td>P{c.priority}</td><td>{c.assignee_name ?? <span className="muted">unassigned</span>}</td><td>{when(c.updated_at)}</td></tr>)}</tbody></table>}
      </Panel>
      {open && <CaseDrawer id={open} onClose={() => { setParams({}); list.reload(); }} />}
    </div>
  );
}

export function NewCase({ types, leadId, onDone }: { types: any[]; leadId?: string; onDone: (id?: string) => void }) {
  const [type, setType] = useState(types[0]?.id ?? ''); const [lead, setLead] = useState(leadId ?? ''); const [q, setQ] = useState(''); const [err, setErr] = useState<unknown>(null);
  const leads = useLoad(() => (leadId || q.length < 2 ? Promise.resolve([]) : api(`/crm/leads?q=${encodeURIComponent(q)}&limit=8`)), [q]);
  useEffect(() => { if (!type && types[0]) setType(types[0].id); }, [types, type]);
  return <Panel title="New application">
    <div className="row wrap">
      <label className="field"><span>Application type</span><select aria-label="Application type" value={type} onChange={(e) => setType(e.target.value)}>{types.map((t) => <option key={t.id} value={t.id}>{t.name}{t.business_name ? ` — ${t.business_name}` : ''}</option>)}</select></label>
      {!leadId && <label className="field"><span>Applicant (CRM lead, optional)</span><input placeholder="Search leads…" value={q} onChange={(e) => { setQ(e.target.value); setLead(''); }} /></label>}
      {!leadId && (leads.data ?? []).length > 0 && !lead && <div className="pick-list">{leads.data.map((l: any) => <button key={l.id} className="btn sm" onClick={() => { setLead(l.id); setQ(`${l.first_name} ${l.last_name}`); }}>{l.first_name} {l.last_name} {l.email ? `· ${l.email}` : ''}</button>)}</div>}
    </div>
    <ErrorNote error={err} />
    <div className="row"><button className="btn btn-gold" disabled={!type} onClick={async () => { setErr(null); try { const c = await api('/cases', { body: { case_type_id: type, ...(lead ? { lead_id: lead } : {}) } }); onDone(c.id); } catch (e) { setErr(e); } }}>Create draft</button>
      <button className="btn btn-ghost" onClick={() => onDone()}>Cancel</button></div>
  </Panel>;
}

function FieldInput({ f, value, onChange, disabled, error }: { f: any; value: any; onChange: (v: any) => void; disabled: boolean; error?: string }) {
  const id = `cf-${f.key}`;
  const input = f.type === 'select' ? <select id={id} disabled={disabled} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}><option value="">—</option>{f.options.map((o: string) => <option key={o}>{o}</option>)}</select>
    : f.type === 'boolean' ? <select id={id} disabled={disabled} value={value === true ? 'yes' : value === false ? 'no' : ''} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === 'yes')}><option value="">—</option><option value="yes">Yes</option><option value="no">No</option></select>
    : <input id={id} disabled={disabled} type={f.type === 'number' || f.type === 'money' ? 'number' : f.type === 'date' ? 'date' : 'text'} step={f.type === 'money' ? '0.01' : undefined} value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : f.type === 'number' || f.type === 'money' ? Number(e.target.value) : e.target.value)} />;
  return <label className={`field ${error ? 'has-error' : ''}`} htmlFor={id}><span>{f.label}{f.required && <b className="req" aria-label="required"> *</b>}</span>{input}{error && <small className="err">{error}</small>}</label>;
}

export function CaseDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useApp();
  const d = useLoad(() => api(`/cases/${id}`), [id]);
  const people = useLoad(() => api('/crm/assignees').catch(() => []));
  const [draft, setDraft] = useState<Record<string, any> | null>(null); const [err, setErr] = useState<any>(null); const [msg, setMsg] = useState('');
  const [note, setNote] = useState(''); const [stepNote, setStepNote] = useState(''); const [decision, setDecision] = useState<'approved' | 'declined'>('approved'); const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { if (d.data) setDraft({ ...d.data.case.data }); }, [d.data]);
  const act = async (fn: () => Promise<unknown>, ok: string) => { setErr(null); setMsg(''); setBusy(true); try { await fn(); setMsg(ok); d.reload(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  if (!d.data || !draft) return <div className="drawer wide" role="dialog" aria-label="Application"><p className="muted">Loading…</p></div>;
  const c = d.data.case; const final = ['approved', 'declined', 'withdrawn', 'closed'].includes(c.status); const write = can('cases.write') && !final;
  const fieldErrors: Record<string, string> = err?.details?.fields ?? {};
  const dirty = JSON.stringify(draft) !== JSON.stringify(c.data);
  const upload = async (f: File) => act(async () => { const b64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = rej; r.readAsDataURL(f); });
    await api(`/cases/${id}/documents`, { body: { name: f.name, mime: f.type, content_base64: b64 } }); }, `Uploaded ${f.name}`);
  return (
    <div className="drawer wide" role="dialog" aria-label={`Application ${c.case_number}`}>
      <div className="row between"><div><code>{c.case_number}</code> <Badge tone={caseTone(c.status)}>{label(c.status)}</Badge>{d.data.pending_decision && <Badge tone="warn">decision awaiting approval</Badge>}<h2>{c.title}</h2>
        <small className="muted">{c.type_name}{d.data.lead ? ` · applicant ${d.data.lead.first_name} ${d.data.lead.last_name}` : ''} · created {when(c.created_at)}</small></div>
        <button className="btn btn-ghost" onClick={onClose}>Close</button></div>
      {msg && <p className="ok-text" role="status">{msg}</p>}<ErrorNote error={err} />
      {c.decision && <div className={`check-result ${c.decision === 'approved' ? 'ok' : 'bad'}`}><b>{c.decision === 'approved' ? 'Approved' : 'Declined'}</b> {when(c.decided_at)} — {c.decision_reason}</div>}
      <div className="grid-2">
        <section>
          <h4>Application details</h4>
          <div className="case-form">{d.data.fields.map((f: any) => <FieldInput key={f.key} f={f} value={draft[f.key]} disabled={!write} error={fieldErrors[f.key]} onChange={(v) => setDraft({ ...draft, [f.key]: v })} />)}</div>
          {write && <div className="row"><button className="btn btn-gold" disabled={!dirty || busy} onClick={() => act(() => api(`/cases/${id}`, { method: 'PATCH', body: { data: draft } }), 'Saved')}>Save changes</button>
            {dirty && <button className="btn btn-ghost" onClick={() => setDraft({ ...c.data })}>Discard</button>}</div>}
          {!write && !final && <p className="muted small">Read-only: your role cannot edit applications.</p>}
          {final && <p className="muted small">This application is {label(c.status)} and can no longer be edited.</p>}
        </section>
        <section>
          {can('cases.write') && <>
            <h4>Workflow</h4>
            {d.data.allowed_transitions.some((t: string) => t === 'withdrawn' || t === 'pending_documents') && <input aria-label="Workflow note" placeholder="Note for this step (required to withdraw)" value={stepNote} onChange={(e) => setStepNote(e.target.value)} />}
            <div className="row wrap">{d.data.allowed_transitions.map((t: string) => <button key={t} className={`btn sm ${t === 'withdrawn' ? 'btn-warn' : ''}`} disabled={busy || dirty || (t === 'withdrawn' && !stepNote.trim())}
              title={dirty ? 'Save changes first' : t === 'withdrawn' && !stepNote.trim() ? 'Enter a reason to withdraw' : undefined}
              onClick={() => act(async () => { await api(`/cases/${id}/status`, { body: { to: t, ...(stepNote.trim() ? { note: stepNote.trim() } : {}) } }); setStepNote(''); }, `Moved to ${label(t)}`)}>{t === 'submitted' ? 'Submit application' : `Move to ${label(t)}`}</button>)}
              {d.data.allowed_transitions.length === 0 && <span className="muted small">No further workflow steps.</span>}</div>
            <label className="field"><span>Assignee</span><select aria-label="Assignee" value={c.assignee_user_id ?? ''} disabled={busy} onChange={(e) => act(() => api(`/cases/${id}/assign`, { body: { user_id: e.target.value || null } }), 'Assignment updated')}>
              <option value="">Unassigned</option>{(people.data ?? []).filter((u: any) => u.can_work_cases || u.id === c.assignee_user_id).map((u: any) => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select></label>
            <label className="field"><span>Priority</span><select aria-label="Priority" value={c.priority} disabled={!write || busy} onChange={(e) => act(() => api(`/cases/${id}`, { method: 'PATCH', body: { priority: Number(e.target.value) } }), 'Priority updated')}>{[1, 2, 3, 4, 5].map((p) => <option key={p} value={p}>P{p}{p === 1 ? ' (most urgent)' : ''}</option>)}</select></label>
            {c.status === 'in_review' && !d.data.pending_decision && <div className="decision-box">
              <h4>Request a decision</h4><p className="muted small">A second person with decision authority must approve it (four-eyes).</p>
              <div className="row"><label className="check"><input type="radio" checked={decision === 'approved'} onChange={() => setDecision('approved')} /> Approve</label><label className="check"><input type="radio" checked={decision === 'declined'} onChange={() => setDecision('declined')} /> Decline</label></div>
              <textarea rows={2} placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
              <button className="btn btn-gold" disabled={reason.trim().length < 3 || busy} onClick={() => act(async () => { await api(`/cases/${id}/decision-request`, { body: { decision, reason } }); setReason(''); }, 'Decision sent for approval — see Approvals')}>Send for approval</button></div>}
            {d.data.pending_decision && <p className="note">Decision ({d.data.pending_decision.payload.decision}) awaiting a second approver since {when(d.data.pending_decision.created_at)}.</p>}
          </>}
          <h4>Supporting documents</h4>
          {can('cases.write') && !['withdrawn', 'closed'].includes(c.status) && <input type="file" aria-label="Upload supporting document" accept="application/pdf,image/png,image/jpeg" disabled={busy} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />}
          {d.data.documents.length === 0 ? <p className="muted small">No documents yet.</p> : <ul className="doc-list">{d.data.documents.map((x: any) => <li key={x.id}><button className="link" onClick={() => download(`/documents/${x.id}/download`, x.name).catch(setErr)}>{x.name}</button> <small className="muted">{(x.size_bytes / 1024).toFixed(1)} KB · {x.category === 'client_upload' ? 'from client' : 'staff'} · {when(x.created_at)}</small></li>)}</ul>}
          {can('cases.write') && <div className="row"><input placeholder="Add an internal note" value={note} onChange={(e) => setNote(e.target.value)} /><button className="btn" disabled={!note.trim() || busy} onClick={() => act(async () => { await api(`/cases/${id}/notes`, { body: { body: note } }); setNote(''); }, 'Note added')}>Add note</button></div>}
          <h4>History</h4>
          <ol className="case-history" tabIndex={0} aria-label="Application history">{[...d.data.events].reverse().map((e: any) => <li key={e.id}><span className="tl-dot" /><div><b>{e.kind === 'status_change' || e.kind === 'decision' ? `${label(e.from_status ?? '')} → ${label(e.to_status ?? '')}` : label(e.kind)}</b>{e.body && <small>{e.body}</small>}<small>{e.actor_name ?? e.actor_type}</small></div><time>{when(e.created_at)}</time></li>)}</ol>
        </section>
      </div>
    </div>
  );
}

const FIELD_TYPES = ['text', 'number', 'money', 'date', 'select', 'boolean'];
function FormsManager({ types, onChange }: { types: any[]; onChange: () => void }) {
  const structure = useLoad(() => api('/tenant/structure').catch(() => ({ businesses: [] })));
  const blank = { name: '', key: '', prefix: '', business_id: '', fields: [{ key: '', label: '', type: 'text', required: true, options: '' }] };
  const [f, setF] = useState<any>(blank); const [err, setErr] = useState<unknown>(null); const [msg, setMsg] = useState('');
  const setField = (i: number, patch: any) => { const fields = [...f.fields]; fields[i] = { ...fields[i], ...patch }; setF({ ...f, fields }); };
  const valid = f.name.length >= 2 && /^[a-z][a-z0-9_]{1,60}$/.test(f.key) && /^[A-Z]{2,6}$/.test(f.prefix) && f.fields.length > 0
    && f.fields.every((x: any) => /^[a-z][a-z0-9_]{0,40}$/.test(x.key) && x.label && (x.type !== 'select' || x.options.split(',').map((o: string) => o.trim()).filter(Boolean).length > 0));
  const save = async () => { setErr(null); setMsg(''); try {
    await api('/cases/types', { body: { name: f.name, key: f.key, prefix: f.prefix, ...(f.business_id ? { business_id: f.business_id } : {}),
      fields: f.fields.map((x: any) => ({ key: x.key, label: x.label, type: x.type, required: x.required, ...(x.type === 'select' ? { options: x.options.split(',').map((o: string) => o.trim()).filter(Boolean) } : {}) })) } });
    setF(blank); setMsg('Application form created'); onChange(); } catch (e) { setErr(e); } };
  return <Panel title="Application forms">
    <table className="table compact"><thead><tr><th>Form</th><th>Business</th><th>Fields</th><th>Status</th><th /></tr></thead>
      <tbody>{types.map((t) => <tr key={t.id}><td><b>{t.name}</b> <small className="muted">{t.prefix} · {t.key}</small></td><td>{t.business_name ?? '—'}</td><td>{t.fields.length} ({t.fields.filter((x: any) => x.required).length} required)</td>
        <td><Badge tone={t.active ? 'ok' : 'muted'}>{t.active ? 'active' : 'inactive'}</Badge></td>
        <td><button className="btn sm" onClick={async () => { try { await api(`/cases/types/${t.id}`, { method: 'PATCH', body: { active: !t.active } }); onChange(); } catch (e) { setErr(e); } }}>{t.active ? 'Deactivate' : 'Activate'}</button></td></tr>)}</tbody></table>
    <h4>New application form</h4>
    <div className="row wrap">
      <label className="field"><span>Name *</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Auto Refinance Application" /></label>
      <label className="field"><span>Key * (a-z, 0-9, _)</span><input value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} placeholder="auto_refinance" /></label>
      <label className="field"><span>Number prefix * (2–6 capitals)</span><input value={f.prefix} onChange={(e) => setF({ ...f, prefix: e.target.value.toUpperCase() })} placeholder="ARF" /></label>
      <label className="field"><span>Business</span><select aria-label="Business for this form" value={f.business_id} onChange={(e) => setF({ ...f, business_id: e.target.value })}><option value="">Any</option>{structure.data?.businesses?.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
    </div>
    {f.fields.map((x: any, i: number) => <div key={i} className="row wrap field-row">
      <input aria-label={`Field ${i + 1} key`} placeholder="field_key" value={x.key} onChange={(e) => setField(i, { key: e.target.value })} />
      <input aria-label={`Field ${i + 1} label`} placeholder="Label shown to staff" value={x.label} onChange={(e) => setField(i, { label: e.target.value })} />
      <select aria-label={`Field ${i + 1} type`} value={x.type} onChange={(e) => setField(i, { type: e.target.value })}>{FIELD_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
      {x.type === 'select' && <input aria-label={`Field ${i + 1} options`} placeholder="Option A, Option B" value={x.options} onChange={(e) => setField(i, { options: e.target.value })} />}
      <label className="check"><input type="checkbox" checked={x.required} onChange={(e) => setField(i, { required: e.target.checked })} /> required</label>
      <button className="btn sm btn-ghost" aria-label={`Remove field ${i + 1}`} disabled={f.fields.length === 1} onClick={() => setF({ ...f, fields: f.fields.filter((_: any, j: number) => j !== i) })}>Remove</button></div>)}
    <div className="row"><button className="btn sm" onClick={() => setF({ ...f, fields: [...f.fields, { key: '', label: '', type: 'text', required: false, options: '' }] })}>+ Field</button>
      <button className="btn btn-gold" disabled={!valid} title={valid ? undefined : 'Name, key, prefix and every field’s key and label are required; select fields need options'} onClick={save}>Create form</button></div>
    {msg && <p className="ok-text" role="status">{msg}</p>}<ErrorNote error={err} />
    <p className="muted small">After creation a form’s fields are fixed so existing applications keep validating; create a new version instead of editing.</p>
  </Panel>;
}
