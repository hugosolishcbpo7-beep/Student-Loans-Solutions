/** CRM module pages: Guidelines, Calendar, Billing, SMS, Reports, Insights. All data is live and tenant-scoped. */
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, money, when } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, Stat, useLoad } from '../components/ui';
import { CrmModuleNav } from './ClientFile';

const FILE_TYPES: [string, string][] = [['student_loan', 'Student Loan'], ['debt_validation', 'Debt Validation'], ['debt_settlement', 'Debt Settlement'], ['mca_debt_resolution', 'MCA Debt Resolution'],
  ['mca_financing', 'MCA Financing'], ['auto_refinance', 'Auto Refinance'], ['medical_bills', 'Medical Bills'], ['personal_loan', 'Personal Loan'], ['general', 'General']];
const label = (s: string) => (s ?? '').replace(/_/g, ' ');
const d10 = (v: any) => (v ? String(v).slice(0, 10) : '—');

function Shell({ active, title, actions, children }: { active: string; title: string; actions?: ReactNode; children: ReactNode }) {
  return <div className="slf-portfolio"><CrmModuleNav active={active} /><Link className="slf-back" to="/">← BOS Main</Link>
    <div className="slf-card"><div className="row between wrap"><h2>{title}</h2>{actions}</div>{children}</div></div>;
}

// ═════════ Guidelines ═════════
export function CrmGuidelines() {
  const { can } = useApp(); const [ft, setFt] = useState(''); const [edit, setEdit] = useState<any>(null); const [err, setErr] = useState<unknown>(null);
  const list = useLoad(() => api(`/crm/guidelines${ft ? `?file_type=${ft}` : ''}`), [ft]);
  const save = async () => {
    setErr(null);
    try {
      const body = { title: edit.title.trim(), body: edit.body.trim(), file_type: edit.file_type || null, sort: Number(edit.sort) || 100 };
      if (edit.id) await api(`/crm/guidelines/${edit.id}`, { method: 'PATCH', body }); else await api('/crm/guidelines', { body });
      setEdit(null); list.reload();
    } catch (e) { setErr(e); }
  };
  return <Shell active="Guidelines" title="Guidelines" actions={<div className="row">
    <select aria-label="File type" value={ft} onChange={(e) => setFt(e.target.value)}><option value="">All file types</option>{FILE_TYPES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
    {can('tenant.manage') && !edit && <button className="btn btn-gold" onClick={() => setEdit({ title: '', body: '', file_type: ft, sort: 100 })}>New guideline</button>}</div>}>
    <p className="slf-hint">Scripts, checklists and compliance rules for each kind of file. Staff see the ones for the file they are working.</p>
    <ErrorNote error={err ?? list.error} />
    {edit && <div className="note"><div className="form-grid">
      <Field label="Title"><input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field>
      <Field label="Applies to"><select aria-label="Applies to" value={edit.file_type ?? ''} onChange={(e) => setEdit({ ...edit, file_type: e.target.value })}><option value="">Every file type</option>{FILE_TYPES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
      <Field label="Order"><input type="number" value={edit.sort} onChange={(e) => setEdit({ ...edit, sort: e.target.value })} /></Field></div>
      <Field label="Guideline"><textarea rows={10} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></Field>
      <div className="row"><button className="btn btn-gold" disabled={edit.title.trim().length < 2 || !edit.body.trim()} onClick={save}>Save</button><button className="btn btn-ghost" onClick={() => setEdit(null)}>Cancel</button></div></div>}
    {list.data?.length === 0 ? <Empty>No guidelines yet{can('tenant.manage') ? ' — add the first one.' : '.'}</Empty> : <div className="stack">{list.data?.map((g: any) => <article key={g.id} className="guide">
      <header className="row between wrap"><h3>{g.title}</h3><span className="row"><Badge tone="cyan">{g.file_type ? label(g.file_type) : 'all files'}</Badge>
        {can('tenant.manage') && <><button className="btn sm btn-ghost" onClick={() => setEdit({ ...g, file_type: g.file_type ?? '' })}>Edit</button>
          <button className="btn sm btn-ghost" onClick={async () => { if (!window.confirm(`Delete “${g.title}”?`)) return; try { await api(`/crm/guidelines/${g.id}`, { method: 'DELETE' }); list.reload(); } catch (e) { setErr(e); } }}>Delete</button></>}</span></header>
      <div className="guide-body">{g.body}</div><small className="muted">Updated {when(g.updated_at)}{g.updated_by_name ? ` by ${g.updated_by_name}` : ''}</small></article>)}</div>}
  </Shell>;
}

// ═════════ Calendar ═════════
const KIND_TONE: Record<string, any> = { call: 'blue', meeting: 'cyan', follow_up: 'gold', deadline: 'warn', deposit: 'ok', task: 'muted' };
export function CrmCalendar() {
  const { can } = useApp(); const nav = useNavigate();
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth(), 1)); });
  const [mine, setMine] = useState(false); const [form, setForm] = useState<any>(null); const [err, setErr] = useState<unknown>(null);
  const from = month.toISOString().slice(0, 10); const to = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  const ev = useLoad(() => api(`/crm/calendar?from=${from}&to=${to}${mine ? '&mine=true' : ''}`), [from, mine]);
  const byDay = useMemo(() => { const m = new Map<string, any[]>(); for (const e of ev.data ?? []) { const k = new Date(e.at).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }); m.set(k, [...(m.get(k) ?? []), e]); } return [...m.entries()]; }, [ev.data]);
  const shift = (n: number) => setMonth(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + n, 1)));
  return <Shell active="Calendar" title={month.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })} actions={<div className="row wrap">
    <button className="btn sm" onClick={() => shift(-1)} aria-label="Previous month">←</button><button className="btn sm" onClick={() => shift(1)} aria-label="Next month">→</button>
    <label className="check" title="Shows items assigned to you or on clients you own (primary or secondary), plus every unassigned appointment, task and client obligation — so unowned deadlines are never hidden."><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Mine + unassigned</label>
    {can('crm.write') && !form && <button className="btn btn-gold" onClick={() => setForm({ title: '', kind: 'call', date: new Date().toISOString().slice(0, 10), time: '10:00', minutes: '30', lead: null, q: '' })}>New appointment</button>}</div>}>
    <p className="slf-hint">Appointments plus every dated obligation on client files: deposits, validation deadlines, offer expirations, first settlement payments and tasks.
      {mine ? ' Showing items assigned to you, items on clients you own, and everything unassigned.' : ' Showing everything in this workspace.'}</p>
    <ErrorNote error={err ?? ev.error} />
    {form && <NewAppointment form={form} setForm={setForm} onDone={() => { setForm(null); ev.reload(); }} onError={setErr} />}
    {ev.data?.length === 0 ? <Empty>Nothing scheduled this month.</Empty> : byDay.map(([dayLabel, items]) => <section key={dayLabel} className="cal-day"><h4>{dayLabel}</h4>
      <ul className="slf-rows">{items.map((e: any) => <li key={`${e.source}:${e.id}`} className={e.lead_id ? 'clickable' : ''} onClick={() => e.lead_id && nav(`/crm/clients/${e.lead_id}`)}>
        <Badge tone={KIND_TONE[e.kind] ?? 'muted'}>{label(e.kind)}</Badge> {e.source === 'appointment' || e.source === 'task' ? <b>{new Date(e.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</b> : null} {e.title}
        {e.client_no && <small className="muted"> · {e.client_no} {e.client_name}</small>}{e.assigned_name && <small className="muted"> · {e.assigned_name}</small>}
        {e.status && !['scheduled', 'requested', 'proposed', 'accepted', 'open'].includes(e.status) && <Badge tone="muted">{e.status}</Badge>}</li>)}</ul></section>)}
  </Shell>;
}
function NewAppointment({ form, setForm, onDone, onError }: { form: any; setForm: (f: any) => void; onDone: () => void; onError: (e: unknown) => void }) {
  const found = useLoad(() => (form.q.trim().length >= 2 ? api(`/crm/leads?q=${encodeURIComponent(form.q.trim())}&limit=6`) : Promise.resolve([])), [form.q]);
  const save = async () => {
    try {
      const start = new Date(`${form.date}T${form.time}`);
      await api('/crm/appointments', { body: { title: form.title.trim(), kind: form.kind, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + Number(form.minutes) * 60e3).toISOString(), ...(form.lead ? { lead_id: form.lead.id } : {}) } });
      onDone();
    } catch (e) { onError(e); }
  };
  return <div className="note"><div className="form-grid">
    <Field label="Title"><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
    <Field label="Type"><select aria-label="Appointment type" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>{['call', 'meeting', 'follow_up', 'deadline'].map((k) => <option key={k} value={k}>{label(k)}</option>)}</select></Field>
    <Field label="Date"><input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
    <Field label="Time"><input type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} /></Field>
    <Field label="Minutes"><input type="number" min={5} max={1440} value={form.minutes} onChange={(e) => setForm({ ...form, minutes: e.target.value })} /></Field>
    <Field label="Client (optional)">{form.lead ? <span className="row"><b>{form.lead.first_name} {form.lead.last_name}</b><button className="btn sm btn-ghost" onClick={() => setForm({ ...form, lead: null })}>Change</button></span>
      : <><input aria-label="Search client" placeholder="Search name, email…" value={form.q} onChange={(e) => setForm({ ...form, q: e.target.value })} />
        {(found.data ?? []).length > 0 && <ul className="pick">{found.data.map((l: any) => <li key={l.id}><button className="link" onClick={() => setForm({ ...form, lead: l, q: '' })}>{l.first_name} {l.last_name} <small className="muted">{l.email}</small></button></li>)}</ul>}</>}</Field>
  </div><div className="row"><button className="btn btn-gold" disabled={!form.title.trim() || !form.date || !form.time || !(Number(form.minutes) > 0)} onClick={save}>Save appointment</button><button className="btn btn-ghost" onClick={() => setForm(null)}>Cancel</button></div></div>;
}

// ═════════ Billing ═════════
const BILLING_STAGES: [string, string, string][] = [
  ['earned', 'Earned', 'Settlement accepted; waiting for the client\'s first settlement payment'],
  ['eligible', 'Eligible', 'Client paid the creditor; the fee may now be collected'],
  ['payment_recorded', 'Payment recorded', 'Fee payment entered; awaiting verification by a second person'],
  ['payment_verified', 'Payment verified', 'Verified; revenue posted to the ledger'],
  ['collected', 'Collected', 'Funds received; cash posted to the ledger'],
  ['reconciled', 'Reconciled', 'Ledger postings confirmed'],
  ['exception', 'Exception', 'Payment failed, reversed, refunded or disputed — see Finance'],
];
const STAGE_TONE: Record<string, any> = { earned: 'muted', eligible: 'gold', payment_recorded: 'blue', payment_verified: 'cyan', collected: 'ok', reconciled: 'ok', exception: 'bad' };
export function CrmBilling() {
  const { can, me } = useApp(); const nav = useNavigate(); const [status, setStatus] = useState(''); const [err, setErr] = useState<unknown>(null);
  const [recording, setRecording] = useState<any>(null);
  const b = useLoad(() => api(`/crm/billing${status ? `?status=${status}` : ''}`), [status]);
  const step = async (id: string, path: string, body: unknown = {}) => { setErr(null); try { await api(`/crm/offers/${id}/fee-payment${path}`, { body }); setRecording(null); b.reload(); } catch (e) { setErr(e); } };
  const stage = (k: string) => BILLING_STAGES.find(([s]) => s === k);
  return <Shell active="Billing" title="Billing" actions={<select aria-label="Fee status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All fees</option>{BILLING_STAGES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>}>
    <p className="slf-hint">A fee is earned when a settlement is accepted with the client's authorization and becomes eligible only after the client's first payment under that settlement. Collection runs through Finance: record the payment, a second person verifies it, then it is collected and reconciled against the ledger.</p>
    <ErrorNote error={err ?? b.error} />
    {b.data && <div className="stat-grid wide">{BILLING_STAGES.filter(([k]) => k !== 'exception' || b.data.totals.exception_minor > 0).map(([k, t, hint]) => <Stat key={k} label={t} value={money(b.data.totals[`${k}_minor`] ?? 0)} hint={hint} />)}</div>}
    {recording && <div className="note"><b>Record fee payment — {money(recording.fee_minor)} from {recording.first_name} {recording.last_name}</b><div className="form-grid">
      <Field label="Method"><select aria-label="Payment method" value={recording.method} onChange={(e) => setRecording({ ...recording, method: e.target.value })}>{[['ach', 'ACH'], ['check', 'Check'], ['wire', 'Wire'], ['card_terminal', 'Card terminal'], ['cash', 'Cash']].map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
      <Field label="Reference (check #, trace #…)"><input value={recording.reference} onChange={(e) => setRecording({ ...recording, reference: e.target.value })} /></Field>
      <Field label="Received on"><input type="date" max={new Date().toISOString().slice(0, 10)} value={recording.received_on} onChange={(e) => setRecording({ ...recording, received_on: e.target.value })} /></Field></div>
      <div className="row"><button className="btn btn-gold" disabled={recording.reference.trim().length < 3 || !recording.received_on} onClick={() => step(recording.id, '', { method: recording.method, reference: recording.reference.trim(), received_on: recording.received_on })}>Record payment</button>
        <button className="btn btn-ghost" onClick={() => setRecording(null)}>Cancel</button></div></div>}
    {b.data?.rows.length === 0 ? <Empty>No fees in this view.</Empty> : <table className="table"><thead><tr><th>Client</th><th>Creditor</th><th className="num">Settlement</th><th className="num">Fee</th><th>Client's first payment</th><th>Fee payment</th><th>Stage</th><th /></tr></thead>
      <tbody>{b.data?.rows.map((r: any) => <tr key={r.id}><td><button className="link" onClick={() => nav(`/crm/clients/${r.lead_id}`)}><b>{r.client_no}</b> {r.first_name} {r.last_name}</button></td><td>{r.creditor_name}</td>
        <td className="num">{money(r.amount_minor)}</td><td className="num">{money(r.fee_minor)}</td><td>{r.first_payment_made_on ? d10(r.first_payment_made_on) : <span className="muted">due {d10(r.first_payment_date)}</span>}</td>
        <td className="small">{r.fee_payment_id ? <>{r.payment_reference}<br /><span className="muted">{r.payment_state}{r.payment_recorded_by_name ? ` · recorded by ${r.payment_recorded_by_name}` : ''}</span></> : '—'}</td>
        <td><Badge tone={STAGE_TONE[r.billing_status]}>{stage(r.billing_status)?.[1] ?? r.billing_status}</Badge></td>
        <td>{r.billing_status === 'eligible' && can('finance.post') && <button className="btn sm btn-gold" onClick={() => setRecording({ ...r, method: 'ach', reference: '', received_on: new Date().toISOString().slice(0, 10) })}>Record payment</button>}
          {r.billing_status === 'payment_recorded' && can('finance.approve') && <button className="btn sm btn-gold" disabled={r.payment_recorded_by === me?.user.id} title={r.payment_recorded_by === me?.user.id ? 'A different person must verify a payment you recorded' : undefined} onClick={() => step(r.id, '/verify')}>Verify payment</button>}
          {r.billing_status === 'payment_verified' && can('finance.post') && <button className="btn sm btn-gold" onClick={() => step(r.id, '/collect')}>Mark collected</button>}
          {r.billing_status === 'collected' && can('finance.approve') && <button className="btn sm" onClick={() => step(r.id, '/reconcile')}>Reconcile</button>}</td></tr>)}</tbody></table>}
  </Shell>;
}

// ═════════ SMS ═════════
export function CrmSms() {
  const nav = useNavigate(); const list = useLoad(() => api('/crm/sms'));
  return <Shell active="SMS" title="SMS">
    <p className="slf-hint">Text messages sent from client files. External delivery is not enabled yet, so messages are held, encrypted, in the local outbox until a messaging provider is authorized. Compose from a client's SMS tab.</p>
    <ErrorNote error={list.error} />
    {list.data?.length === 0 ? <Empty>No text messages yet.</Empty> : <table className="table"><thead><tr><th>When</th><th>Client</th><th>To</th><th>Message</th><th>Status</th><th>By</th></tr></thead>
      <tbody>{list.data?.map((m: any) => <tr key={m.id}><td className="nowrap">{when(m.created_at)}</td><td>{m.lead_id ? <button className="link" onClick={() => nav(`/crm/clients/${m.lead_id}`)}>{m.client_no} {m.first_name} {m.last_name}</button> : '—'}</td>
        <td className="nowrap">{m.recipient}</td><td>{m.body}</td><td><Badge tone={m.delivery_status === 'delivered' ? 'ok' : m.delivery_status === 'failed' ? 'bad' : 'muted'}>{label(m.delivery_status)}</Badge></td><td>{m.sent_by_name ?? '—'}</td></tr>)}</tbody></table>}
  </Shell>;
}

// ═════════ Reports & Insights ═════════
function Bars({ rows, value, name, fmt = (n: number) => String(n) }: { rows: any[]; value: (r: any) => number; name: (r: any) => string; fmt?: (n: number) => string }) {
  const max = Math.max(1, ...rows.map(value));
  return rows.length === 0 ? <p className="muted small">No data yet.</p> : <div className="bars">{rows.map((r) => <div key={name(r)} className="bar-row"><span>{name(r)}</span><div><i style={{ width: `${(value(r) / max) * 100}%` }} /></div><b>{fmt(value(r))}</b></div>)}</div>;
}
export function CrmReports({ insights = false }: { insights?: boolean }) {
  const r = useLoad(() => api('/crm/reports'));
  const d = r.data;
  return <Shell active={insights ? 'Insights' : 'Reports'} title={insights ? 'Insights' : 'Reports'}>
    <ErrorNote error={r.error} />
    {!d ? <p className="muted">Loading…</p> : <>
      <div className="stat-grid wide">
        <Stat label="Open debt under management" value={money(d.debts.balance_minor)} hint={`${d.debts.debts} debts · ${d.debts.student_loans} student loans`} />
        <Stat label="Saved by clients" value={money(d.deposits.saved_minor)} hint={`${d.deposits.cleared} deposits cleared · ${d.deposits.returned} returned`} />
        <Stat label="Settlements accepted" value={d.settlements.accepted} hint={d.settlements.avg_reduction_pct != null ? `avg. ${d.settlements.avg_reduction_pct}% reduction · ${d.settlements.approved_in_portal} approved in portal` : `${d.settlements.open} open offers`} />
        <Stat label="Fees" value={money(d.settlements.fees_collected_minor)} hint={`collected of ${money(d.settlements.fees_earned_minor)} earned`} />
      </div>
      <div className="cf-two">
        <section><h4>New clients by month</h4><Bars rows={d.new_clients} value={(x) => x.n} name={(x) => x.month} /></section>
        <section><h4>Clients by file type</h4><Bars rows={d.file_types} value={(x) => x.n} name={(x) => label(x.file_type)} /></section>
        <section><h4>Pipeline</h4><Bars rows={d.pipeline} value={(x) => x.n} name={(x) => x.status} /></section>
        <section><h4>Enrollments</h4><Bars rows={d.enrollments} value={(x) => x.enrolled_minor} name={(x) => `${x.status} (${x.n})`} fmt={money} /></section>
        <section><h4>Debt validation outcomes</h4><Bars rows={d.validation} value={(x) => x.n} name={(x) => label(x.status)} /></section>
        {!insights && <section><h4>Export</h4><p className="small muted">Download the full report data.</p><button className="btn sm" onClick={() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })); a.download = `crm-report-${d.generated_at.slice(0, 10)}.json`; a.click(); URL.revokeObjectURL(a.href); }}>Download report (JSON)</button></section>}
      </div>
      <p className="muted small">Generated {when(d.generated_at)}</p>
    </>}
  </Shell>;
}
