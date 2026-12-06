/**
 * Client Dashboard — the client file for Student Loan, Debt Validation and other debt-relief files.
 * Layout follows the SLF CRM client dashboard: identity + profile on the left; module bar, action bar and record
 * tabs on the right. Every figure is live; actions that are not built yet are shown disabled with the reason.
 */
import { useLayout, CustomFieldsPanel } from '../components/CustomFields';
import { PaymentCards, Emails, ServiceInfo, AgreementFromCrm } from './ClientService';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { api, download, money, when } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, Stat, statusTone, useLoad } from '../components/ui';
import { caseTone } from './Cases';
import { AGREEMENT_LABEL, agreementTone } from '../agreementStatus';

const FILE_TYPES: [string, string][] = [['general', 'General'], ['student_loan', 'Student Loan'], ['debt_settlement', 'Debt Settlement'], ['debt_validation', 'Debt Validation'], ['mca_financing', 'MCA Financing'],
  ['mca_debt_resolution', 'MCA Debt Resolution'], ['auto_refinance', 'Auto Refinance'], ['medical_bills', 'Medical Bills'], ['personal_loan', 'Personal Loan']];
const BRANDS: Record<string, [string, string]> = { student_loan: ['SLF CRM', 'Student Loan Forgiveness'], debt_validation: ['DV CRM', 'Debt Validation'],
  debt_settlement: ['DS CRM', 'Debt Settlement'], mca_debt_resolution: ['MCA CRM', 'MCA Debt Resolution'], mca_financing: ['MCA CRM', 'MCA Financing'] };
const DEBT_KINDS: [string, string][] = [['credit_card', 'Credit card'], ['medical', 'Medical'], ['personal_loan', 'Personal loan'], ['student_loan_federal', 'Student loan — federal'],
  ['student_loan_private', 'Student loan — private'], ['auto', 'Auto'], ['collection', 'Collection'], ['mca', 'MCA'], ['other', 'Other']];
const LOAN_PROGRAMS = ['direct_subsidized', 'direct_unsubsidized', 'direct_plus', 'direct_consolidation', 'ffel', 'perkins', 'private'];
const LOAN_STATUSES = ['in_school', 'grace', 'in_repayment', 'deferment', 'forbearance', 'delinquent', 'default'];
const INCOME = ['wages', 'self_employment', 'benefits', 'support', 'other_income'];
const EXPENSE = ['housing', 'utilities', 'food', 'transportation', 'insurance', 'medical', 'childcare', 'education', 'debt_payments', 'other_expense'];
const LEAD_STATUSES: [string, string][] = [['new', 'New Lead'], ['contacted', 'Contacted'], ['qualified', 'Qualified'], ['converted', 'Converted'], ['lost', 'Lost']];
const label = (s: string) => (s ?? '').replace(/_/g, ' ');
const toMinor = (s: string) => { const n = Number(String(s).replace(/[$,\s]/g, '')); return String(s).trim() !== '' && Number.isFinite(n) ? Math.round(n * 100) : NaN; };
const d10 = (v: any) => (v ? String(v).slice(0, 10) : '');
const today = () => new Date().toISOString().slice(0, 10);
const debtTone = (s: string): any => ({ settled: 'ok', paid_off: 'ok', in_negotiation: 'cyan', enrolled: 'gold', pending_review: 'muted', excluded: 'muted', withdrawn: 'muted' }[s] ?? 'muted');
const valTone = (s: string): any => ({ requested: 'gold', validated: 'warn', not_validated: 'ok', no_response: 'ok', not_requested: 'muted' }[s] ?? 'muted');
type Run = (fn: () => Promise<unknown>, ok?: string) => Promise<void>;

/** CRM module bar shared by the client dashboard and the portfolio views. Unbuilt modules are disabled, never dead. */
export const CRM_MODULES: { label: string; to: string | null }[] = [
  { label: 'Dashboard', to: '/' }, { label: 'Guidelines', to: '/crm/guidelines' }, { label: 'Contacts', to: '/crm' }, { label: 'Creditors', to: '/crm/portfolio/creditors' },
  { label: 'Tasks', to: '/tasks' }, { label: 'Calendar', to: '/crm/calendar' }, { label: 'Enrollments', to: '/crm/portfolio/enrollments' }, { label: 'Accounting', to: '/finance' },
  { label: 'Billing', to: '/crm/billing' }, { label: 'Settlements', to: '/crm/portfolio/settlements' }, { label: 'Docs', to: '/agreements' }, { label: 'Files', to: '/documents' },
  { label: 'E-Marketing', to: '/marketing' }, { label: 'SMS', to: '/crm/sms' }, { label: 'Reports', to: '/crm/reports' }, { label: 'Insights', to: '/crm/insights' }, { label: 'Admin', to: '/tenants' },
];
export function CrmModuleNav({ active }: { active: string }) {
  return <nav className="slf-modules" aria-label="CRM modules">{CRM_MODULES.map((m) => m.to
    ? <Link key={m.label} to={m.to} className={m.label === active ? 'on' : ''} aria-current={m.label === active ? 'page' : undefined}>{m.label}</Link>
    : <button key={m.label} type="button" disabled title={`${m.label} is not built yet`}>{m.label}</button>)}</nav>;
}

type View = 'history' | 'calls' | 'emails' | 'notes' | 'emarketing' | 'sms' | 'docs' | 'service' | 'events' | 'tasks' | 'alerts' | 'cards' | 'bank' | 'debts' | 'loans' | 'lenders' | 'servicing'
  | 'validation' | 'budget' | 'program' | 'settlements' | 'applications';
const TABS: [View, string][] = [['history', 'History'], ['calls', 'Calls'], ['emails', 'Emails'], ['notes', 'Notes'], ['emarketing', 'E-Marketing'], ['sms', 'SMS'], ['docs', 'Docs'], ['service', 'Agreement Info'],
  ['events', 'Events'], ['tasks', 'Tasks'], ['alerts', 'Alerts'], ['cards', 'Credit Cards'], ['bank', 'Bank Accounts'], ['debts', 'Debts'], ['loans', 'Loans'], ['lenders', 'Lenders'], ['servicing', 'Servicing']];
const EVENT_KINDS = ['profile', 'status_change', 'system', 'debt', 'budget', 'enrollment', 'settlement', 'alert', 'document'];

export default function ClientFile() {
  const { id = '' } = useParams(); const nav = useNavigate(); const { can } = useApp();
  const f = useLoad(() => api(`/crm/clients/${id}/file`), [id]);
  const favs = useLoad(() => api('/crm/favorites').catch(() => []), [id]);
  const [view, setView] = useState<View>('history'); const [q, setQ] = useState('');
  const [err, setErr] = useState<unknown>(null); const [msg, setMsg] = useState('');
  const [alerting, setAlerting] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);
  const leadLayout = useLayout('leads');
  const run: Run = async (fn, ok) => { setErr(null); setMsg(''); try { await fn(); if (ok) setMsg(ok); f.reload(); favs.reload(); } catch (e) { setErr(e); } };
  useEffect(() => { setView('history'); setQ(''); }, [id]);
  if (f.error) return <div><ErrorNote error={f.error} /><Link to="/crm">← Back to Contacts</Link></div>;
  if (!f.data) return <p className="muted">Loading client dashboard…</p>;
  const { client: c } = f.data; const dv = c.file_type === 'debt_validation';
  const [brand, sub] = BRANDS[c.file_type] ?? ['Aetherion CRM', FILE_TYPES.find(([k]) => k === c.file_type)?.[1] ?? 'Client file'];
  const tabs: [View, string][] = dv ? [...TABS.slice(0, 1), ['validation', 'Validation'], ...TABS.slice(1)] : TABS;
  const exportFile = () => {
    const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), ...f.data }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${c.client_no}-${c.last_name || c.first_name}.json`; a.click(); URL.revokeObjectURL(a.href);
  };
  const remove = () => {
    if (!window.confirm(`Delete ${c.first_name} ${c.last_name} (${c.client_no})?\n\nThe file is archived, not destroyed: its history and audit trail are kept and it can be restored from CRM → Archived leads.`)) return;
    run(async () => { await api(`/crm/leads/${id}/archive`, { body: { archived: true, reason: 'Deleted from client dashboard' } }); nav('/crm'); });
  };
  const clone = () => {
    if (!window.confirm(`Create a new client from ${c.first_name} ${c.last_name}'s contact details? Debts, SSN, history and documents are not copied.`)) return;
    run(async () => {
      const n = (await api('/crm/leads?allow_duplicate=true', { body: Object.fromEntries(Object.entries({ first_name: c.first_name, last_name: c.last_name, email: c.email, phone: c.phone, business_id: c.business_id }).filter(([, v]) => v)), ...(leadLayout ? { custom: Object.fromEntries(leadLayout.sections.flatMap((s) => s.fields).filter((x) => x.type !== 'formula' && c.custom?.[x.key] !== undefined).map((x) => [x.key, c.custom[x.key]])) } : {}) })).lead;
      await api(`/crm/clients/${n.id}/profile`, { method: 'PATCH', body: Object.fromEntries(Object.entries({ file_type: c.file_type, address_line1: c.address_line1, address_line2: c.address_line2, city: c.city, state: c.state, postal_code: c.postal_code }).filter(([, v]) => v)) });
      nav(`/crm/clients/${n.id}`);
    }, 'Client cloned');
  };
  const actions: [string, () => void, boolean, View?][] = [
    ['Edit Contact', () => { profileRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); profileRef.current?.querySelector<HTMLElement>('input, select')?.focus(); }, can('crm.write')],
    ['Clone', clone, can('crm.write')], ['Create Order', () => setView('applications'), can('cases.read'), 'applications'], ['Budget Analysis', () => setView('budget'), true, 'budget'],
    ['Creditors', () => setView('debts'), true, 'debts'], ['Enrollment', () => setView('program'), true, 'program'], ['Settlements', () => setView('settlements'), true, 'settlements'],
    ['Add Alert', () => setAlerting((a) => !a), can('crm.write')],
  ];
  return (
    <div className="slf">
      <aside className="slf-left" aria-label="Client identity and profile">
        <div className="slf-brand">{brand}</div>
        <div className="slf-sub">{sub}</div>
        <div className="slf-title">Client Dashboard</div>
        <nav className="slf-crumbs" aria-label="Breadcrumb"><Link to="/crm">Main CRM</Link> / <Link to="/crm">Contacts</Link> / <span>{c.first_name} {c.last_name}</span></nav>
        <h1 className="slf-name">{c.first_name} {c.last_name} <span className="slf-id">{c.client_no}</span>
          <button className={`star ${f.data.favorite ? 'on' : ''}`} aria-pressed={f.data.favorite} aria-label={f.data.favorite ? 'Remove from favourites' : 'Add to favourites'}
            onClick={() => run(() => api(`/crm/clients/${id}/favorite`, { method: 'PUT', body: { favorite: !f.data.favorite } }))}>★</button></h1>
        {c.agreement_status && <p className="slf-agreement">Service Agreement: <Badge tone={agreementTone(c.agreement_status)}>{AGREEMENT_LABEL[c.agreement_status] ?? c.agreement_status}</Badge> <small className="muted">{when(c.agreement_status_at)}</small></p>}
        <div className="slf-buttons">
          {can('agreements.send') && <button className="btn sm slf-btn-gold" onClick={() => setView('docs')}>Prepare Service Agreement</button>}
          {can('cases.write') && <button className="btn sm slf-btn-gold" onClick={() => setView('applications')}>+ New Case</button>}
          <button className="btn sm" onClick={exportFile}>Export</button>
          {can('crm.write') && <button className="btn sm slf-btn-danger" onClick={remove}>Delete</button>}
        </div>
        <label className="slf-status"><span>Update Status</span>
          <select aria-label="Update status" disabled={!can('crm.write')} value={c.status} onChange={(e) => run(() => api(`/crm/leads/${id}`, { method: 'PATCH', body: { status: e.target.value } }), 'Status updated')}>
            {LEAD_STATUSES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
        {dv && <p className="slf-dv small"><b>Validation:</b> {f.data.validation.requested} open{f.data.validation.overdue ? <> · <span className="bad-text">{f.data.validation.overdue} past due</span></> : ''} · {f.data.validation.not_validated} not validated · {f.data.validation.validated} validated</p>}
        <div ref={profileRef}><ProfileCard file={f.data} onSaved={() => run(async () => undefined, 'Profile saved')} onError={setErr} /></div>
        {leadLayout && <section className="slf-extra" aria-label="Additional information"><h3>Additional Information</h3>
          <CustomFieldsPanel layout={leadLayout} record={c} canEdit={can('crm.write')} save={(custom) => api(`/crm/leads/${id}`, { method: 'PATCH', body: { custom } }).then(() => f.reload())} /></section>}
      </aside>

      <section className="slf-right">
        <CrmModuleNav active="Contacts" />
        <Link className="slf-back" to="/">← BOS Main</Link>
        <div className="slf-actions">
          <input className="slf-search" aria-label="Search this contact's records" placeholder="Search this contact's records…" value={q}
            onChange={(e) => { setQ(e.target.value); if (!['history', 'calls', 'emails', 'notes', 'sms', 'events'].includes(view)) setView('history'); }} />
          {actions.map(([t, fn, ok, v]) => <button key={t} type="button" className={`slf-link ${v && v === view ? 'on' : ''}`} disabled={!ok} title={ok ? undefined : 'You do not have permission for this action'} onClick={fn}>{t}</button>)}
          <label className="slf-favs"><span>Favorites</span>
            <select aria-label="Favorites" value="" onChange={(e) => e.target.value && nav(`/crm/clients/${e.target.value}`)}>
              <option value="">— select —</option>{(favs.data ?? []).filter((x: any) => x.id !== id).map((x: any) => <option key={x.id} value={x.id}>{x.client_no} · {x.first_name} {x.last_name}</option>)}</select></label>
        </div>
        {alerting && <AddAlert leadId={id} onDone={() => { setAlerting(false); run(async () => undefined, 'Alert added'); }} onCancel={() => setAlerting(false)} onError={setErr} />}
        {msg && <p className="ok-text" role="status">{msg}</p>}<ErrorNote error={err} />
        {f.data.alerts.length > 0 && <div className="cf-alerts" role="region" aria-label="Client alerts">{f.data.alerts.map((a: any) => <div key={a.id} className={`cf-alert sev-${a.severity}`}>
          <Badge tone={a.severity === 'critical' ? 'bad' : a.severity === 'warning' ? 'warn' : 'blue'}>{a.severity}</Badge><span className="cf-alert-text">{a.body}</span>{a.due_at && <time>{when(a.due_at)}</time>}
          {can('crm.write') && <button className="btn sm btn-ghost" onClick={() => run(() => api(`/crm/alerts/${a.id}/dismiss`, { body: {} }))}>Dismiss</button>}</div>)}</div>}
        <div className="slf-card">
          <div className="slf-tabs" role="tablist" aria-label="Client records">{tabs.map(([k, t]) => <button key={k} role="tab" aria-selected={view === k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{t}</button>)}</div>
          <RecordView view={view} file={f.data} q={q} run={run} onError={setErr} leadId={id}
            goTo={(v) => { if (v === 'profile') { profileRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); profileRef.current?.querySelector<HTMLElement>('input, select')?.focus(); } else setView(v as View); }} />
        </div>
      </section>
    </div>
  );
}

function RecordView({ view, file, q, run, onError, leadId, goTo }: { view: View; file: any; q: string; run: Run; onError: (e: unknown) => void; leadId: string; goTo: (v: string) => void }) {
  const { can } = useApp(); const nav = useNavigate(); const c = file.client;
  switch (view) {
    case 'history': return <Activity title="Full activity history for this client." items={file.history} q={q} leadId={leadId} composer="note" onChange={() => run(async () => undefined)} onError={onError} />;
    case 'calls': return <Activity title="Calls with this client." items={file.history} kinds={['call']} q={q} leadId={leadId} composer="call" onChange={() => run(async () => undefined)} onError={onError} />;
    case 'emails': return <><Emails leadId={leadId} client={c} run={run} />
      <Activity title="Email activity on this file (sent emails and logged email notes)." items={file.history} kinds={['email']} q={q} leadId={leadId} composer="email" onChange={() => run(async () => undefined)} onError={onError} /></>;
    case 'service': return <ServiceInfo leadId={leadId} run={run} />;
    case 'notes': return <Activity title="Notes and meetings." items={file.history} kinds={['note', 'meeting']} q={q} leadId={leadId} composer="note" onChange={() => run(async () => undefined)} onError={onError} />;
    case 'sms': return <><SmsComposer leadId={leadId} phone={c.phone} run={run} />
      <Activity title="Text messages for this client." items={file.history} kinds={['sms']} q={q} leadId={leadId} onChange={() => run(async () => undefined)} onError={onError} /></>;
    case 'events': return <Activity title="System events: profile, status, debts, budget, program, settlements, alerts." items={file.history} kinds={EVENT_KINDS} q={q} leadId={leadId} onChange={() => run(async () => undefined)} onError={onError} />;
    case 'emarketing': return <div className="slf-pane"><p className="slf-hint">Marketing attribution and consent for this client.</p>
      <div className="slf-kv"><span>Source</span><b>{c.source ?? '—'}</b><span>Campaign</span><b>{c.campaign_name ?? '—'}</b><span>Marketing consent</span><b>{c.consent_marketing ? 'Given' : 'Not given — do not market'}</b></div>
      <Link className="slf-link" to="/marketing">Open E-Marketing →</Link></div>;
    case 'docs': return <div className="slf-pane"><p className="slf-hint">Documents and agreements on this client's file.</p>
      <AgreementFromCrm key={file.agreements.length} leadId={leadId} run={run} goTo={goTo} />
      <h4>Agreements</h4>{file.agreements.length === 0 ? <Empty>No agreements. Prepare one in the Agreement Center.</Empty> : <table className="table"><tbody>{file.agreements.map((a: any) => <tr key={a.id}><td>{a.title}</td><td><Badge tone={a.status === 'completed' ? 'ok' : 'gold'}>{label(a.status)}</Badge></td><td>{when(a.created_at)}</td></tr>)}</tbody></table>}
      <h4>Documents</h4>{can('docs.write') && <UploadDoc leadId={leadId} run={run} />}{file.documents.length === 0 ? <Empty>No documents on this file.</Empty> : <table className="table"><tbody>{file.documents.map((d: any) => <tr key={d.id}><td>{d.name}<br /><small className="muted">{label(d.category)} · v{d.version}</small></td><td>{when(d.created_at)}</td>
        <td>{can('docs.read') && <button className="btn sm btn-ghost" onClick={() => download(`/documents/${d.id}/download`, d.name).catch(onError)}>Download</button>}</td></tr>)}</tbody></table>}
      <Link className="slf-link" to="/agreements">Open Agreement Center →</Link></div>;
    case 'tasks': return <div className="slf-pane">{file.tasks.length === 0 ? <Empty>No tasks for this client.</Empty> : <table className="table"><thead><tr><th>Task</th><th>Due</th><th>Status</th></tr></thead>
      <tbody>{file.tasks.map((t: any) => <tr key={t.id}><td>{t.title}</td><td>{when(t.due_at)}</td><td><Badge tone={statusTone(t.status)}>{t.status}</Badge></td></tr>)}</tbody></table>}<Link className="slf-link" to="/tasks">Open Tasks →</Link></div>;
    case 'alerts': return <div className="slf-pane">{file.alerts.length === 0 ? <Empty>No open alerts. Use “Add Alert” to warn anyone who opens this file.</Empty>
      : <ul className="slf-rows">{file.alerts.map((a: any) => <li key={a.id}><Badge tone={a.severity === 'critical' ? 'bad' : a.severity === 'warning' ? 'warn' : 'blue'}>{a.severity}</Badge> {a.body} <time>{when(a.created_at)}</time></li>)}</ul>}</div>;
    case 'cards': return <PaymentCards leadId={leadId} client={c} run={run} onError={onError} />;
    case 'bank': return <BankAccounts leadId={leadId} holder={`${c.first_name} ${c.last_name}`.trim()} run={run} onError={onError} />;
    case 'debts': return <Debts leadId={leadId} debts={file.debts} run={run} dv={c.file_type === 'debt_validation'} />;
    case 'loans': return <div className="slf-pane"><p className="slf-hint">Federal and private student loans.</p>
      <Debts leadId={leadId} debts={file.debts} run={run} only={(d) => d.kind.startsWith('student_loan')} defaultKind="student_loan_federal" dv={false} /></div>;
    case 'lenders': return <Grouped title="Lenders and creditors on this file." rows={file.debts.filter((d: any) => !['withdrawn'].includes(d.status))} by={(d) => d.creditor_name} />;
    case 'servicing': return <Grouped title="Student-loan servicers, plans and statuses." rows={file.debts.filter((d: any) => d.kind.startsWith('student_loan'))} by={(d) => d.servicer || 'Servicer not recorded'} servicing />;
    case 'validation': return <Validation debts={file.debts} run={run} />;
    case 'budget': return <Budget leadId={leadId} budget={file.budget} run={run} />;
    case 'program': return <Program leadId={leadId} file={file} run={run} />;
    case 'settlements': return <Settlements file={file} run={run} />;
    case 'applications': return <div className="slf-pane">{file.cases.length === 0 ? <Empty>No orders or applications yet.</Empty> : <table className="table"><thead><tr><th>Number</th><th>Type</th><th>Status</th><th>Updated</th></tr></thead>
      <tbody>{file.cases.map((x: any) => <tr key={x.id} className="clickable" onClick={() => nav(`/cases?case=${x.id}`)}><td>{x.case_number}</td><td>{x.type_name}</td><td><Badge tone={caseTone(x.status)}>{label(x.status)}</Badge></td><td>{when(x.updated_at)}</td></tr>)}</tbody></table>}
      {can('cases.write') && <button className="btn btn-gold" onClick={() => nav(`/crm?lead=${leadId}`)}>Start an application</button>}</div>;
  }
}

function Activity({ title, items, kinds, q, leadId, composer, onChange, onError }: { title: string; items: any[]; kinds?: string[]; q: string; leadId: string; composer?: string; onChange: () => void; onError: (e: unknown) => void }) {
  const { can } = useApp(); const [body, setBody] = useState(''); const [kind, setKind] = useState(composer ?? 'note');
  useEffect(() => setKind(composer ?? 'note'), [composer]);
  const shown = useMemo(() => items.filter((h) => (!kinds || kinds.includes(h.kind)) && (!q || h.body.toLowerCase().includes(q.toLowerCase()) || h.kind.includes(q.toLowerCase()))), [items, kinds, q]);
  const log = async () => { try { await api(`/crm/leads/${leadId}/activities`, { body: { kind, body: body.trim() } }); setBody(''); onChange(); } catch (e) { onError(e); } };
  return <div className="slf-pane">
    <p className="slf-hint">{title}{q && <> · filtered by “{q}”</>}</p>
    {composer && can('crm.write') && <div className="row wrap cf-log">
      {composer === 'note' && <select aria-label="Activity type" value={kind} onChange={(e) => setKind(e.target.value)}>{['note', 'call', 'email', 'sms', 'meeting'].map((k) => <option key={k} value={k}>{k === 'sms' ? 'SMS' : k}</option>)}</select>}
      <input aria-label="Activity details" placeholder={kind === 'call' ? 'Call summary — outcome, next step' : kind === 'email' ? 'Email subject and summary' : kind === 'sms' ? 'Text message summary' : 'Add a note…'} value={body}
        onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && body.trim()) log(); }} />
      <button className="btn sm" disabled={!body.trim()} onClick={log}>Log {kind === 'sms' ? 'SMS' : kind}</button></div>}
    {shown.length === 0 ? <Empty>Nothing recorded yet.</Empty> : <ul className="slf-history">{shown.map((h) => <li key={h.id}>
      <time>{new Date(h.created_at).toISOString()}</time><span><b>{h.kind}</b> — {h.body}{h.actor_type === 'customer' ? ' · client (portal)' : h.actor_name ? ` · ${h.actor_name}` : ''}</span></li>)}</ul>}
  </div>;
}

function SmsComposer({ leadId, phone, run }: { leadId: string; phone: string | null; run: Run }) {
  const { can } = useApp(); const [body, setBody] = useState('');
  if (!can('crm.write')) return null;
  const digits = String(phone ?? '').replace(/\D/g, '');
  return <div className="slf-pane slf-compose"><div className="row wrap">
    <textarea aria-label="Text message" rows={2} maxLength={480} placeholder={digits.length >= 10 ? `Text to ${phone}` : 'Add a phone number to the profile to send texts'} disabled={digits.length < 10} value={body} onChange={(e) => setBody(e.target.value)} />
    <button className="btn btn-gold" disabled={digits.length < 10 || !body.trim()} onClick={() => run(async () => { await api(`/crm/clients/${leadId}/sms`, { body: { body: body.trim() } }); setBody(''); }, 'Text queued')}>Send SMS</button></div>
    <small className="muted">{body.length}/480 · External delivery is not enabled yet: messages are held, encrypted, in the local outbox.</small></div>;
}

function UploadDoc({ leadId, run }: { leadId: string; run: Run }) {
  const [shared, setShared] = useState(false); const [busy, setBusy] = useState(false);
  const upload = (f: File) => { setBusy(true); run(async () => {
    try {
      const b64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = rej; r.readAsDataURL(f); });
      await api('/documents', { body: { name: f.name, mime: f.type || 'application/octet-stream', content_base64: b64, category: shared ? 'shared_with_client' : 'client_file', related_type: 'lead', related_id: leadId } });
    } finally { setBusy(false); }
  }, `Uploaded ${f.name}`); };
  return <div className="row wrap slf-upload"><input type="file" aria-label="Upload a document to this client's file" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f); }} />
    <label className="check"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Share with the client in their portal</label>{busy && <span className="muted small">Uploading…</span>}</div>;
}

const ROUTING_OK = (r: string) => /^\d{9}$/.test(r) && [...r].reduce((s, d, i) => s + Number(d) * [3, 7, 1][i % 3], 0) % 10 === 0;
function BankAccounts({ leadId, holder, run, onError }: { leadId: string; holder: string; run: Run; onError: (e: unknown) => void }) {
  const { can } = useApp(); const list = useLoad(() => api(`/crm/clients/${leadId}/bank-accounts`), [leadId]);
  const [f, setF] = useState<any>(null); const [shown, setShown] = useState<Record<string, string>>({});
  const act: Run = async (fn, ok) => { await run(fn, ok); list.reload(); };
  const reveal = async (id: string) => {
    const reason = window.prompt('Reason for viewing the full account number (recorded in the audit log):'); if (!reason) return;
    try { const r = await api(`/crm/bank-accounts/${id}/reveal`, { body: { reason } }); setShown({ ...shown, [id]: r.account_number }); } catch (e) { onError(e); }
  };
  const routingBad = !!f && f.routing.length === 9 && !ROUTING_OK(f.routing);
  return <div className="slf-pane"><p className="slf-hint">Bank accounts for program deposits. Account numbers are encrypted; only the last 4 digits are shown and every full view is audited.</p>
    {can('crm.write') && !f && <div className="row"><button className="btn sm btn-gold" onClick={() => setF({ holder_name: holder, bank_name: '', account_type: 'checking', routing: '', account: '', is_primary: false })}>Add bank account</button></div>}
    {f && <div className="note"><div className="form-grid">
      <Field label="Account holder"><input value={f.holder_name} onChange={(e) => setF({ ...f, holder_name: e.target.value })} /></Field>
      <Field label="Bank"><input value={f.bank_name} onChange={(e) => setF({ ...f, bank_name: e.target.value })} /></Field>
      <Field label="Type"><select aria-label="Account type" value={f.account_type} onChange={(e) => setF({ ...f, account_type: e.target.value })}><option value="checking">Checking</option><option value="savings">Savings</option></select></Field>
      <Field label="Routing number" hint={routingBad ? 'This routing number fails the bank checksum.' : undefined}><input inputMode="numeric" maxLength={9} autoComplete="off" value={f.routing} onChange={(e) => setF({ ...f, routing: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="Account number"><input inputMode="numeric" maxLength={17} autoComplete="off" value={f.account} onChange={(e) => setF({ ...f, account: e.target.value.replace(/\D/g, '') })} /></Field>
      <label className="check"><input type="checkbox" checked={f.is_primary} onChange={(e) => setF({ ...f, is_primary: e.target.checked })} /> Primary account for deposits</label>
    </div><div className="row"><button className="btn btn-gold" disabled={f.holder_name.trim().length < 2 || f.bank_name.trim().length < 2 || !ROUTING_OK(f.routing) || f.account.length < 4} onClick={() => act(async () => {
      await api(`/crm/clients/${leadId}/bank-accounts`, { body: { holder_name: f.holder_name.trim(), bank_name: f.bank_name.trim(), account_type: f.account_type, routing_number: f.routing, account_number: f.account, is_primary: f.is_primary } }); setF(null);
    }, 'Bank account added')}>Save account</button><button className="btn btn-ghost" onClick={() => setF(null)}>Cancel</button></div></div>}
    {list.data?.length === 0 ? <Empty>No bank accounts on file.</Empty> : <table className="table"><thead><tr><th>Bank</th><th>Holder</th><th>Type</th><th>Routing</th><th>Account</th><th /></tr></thead>
      <tbody>{list.data?.map((a: any) => <tr key={a.id}><td><b>{a.bank_name}</b>{a.is_primary && <> <Badge tone="gold">primary</Badge></>}</td><td>{a.holder_name}</td><td>{a.account_type}</td><td className="nowrap">{a.routing_number}</td>
        <td className="nowrap"><code>{shown[a.id] ?? `••••${a.account_last4}`}</code>{!shown[a.id] && can('crm.pii') && <button className="btn sm btn-ghost" onClick={() => reveal(a.id)}>Reveal</button>}</td>
        <td>{can('crm.write') && <span className="row">{!a.is_primary && <button className="btn sm btn-ghost" onClick={() => act(() => api(`/crm/bank-accounts/${a.id}/primary`, { body: {} }), 'Primary account changed')}>Make primary</button>}
          <button className="btn sm btn-ghost" onClick={() => { if (window.confirm(`Remove ${a.bank_name} ••••${a.account_last4}?${a.is_primary && list.data.length > 1 ? ' The most recently added remaining account becomes primary.' : ''}`)) act(() => api(`/crm/bank-accounts/${a.id}`, { method: 'DELETE' }), 'Bank account removed'); }}>Remove</button></span>}</td></tr>)}</tbody></table>}
  </div>;
}

function Grouped({ title, rows, by, servicing }: { title: string; rows: any[]; by: (d: any) => string; servicing?: boolean }) {
  const groups = useMemo(() => { const m = new Map<string, any[]>(); for (const r of rows) { const k = by(r); m.set(k, [...(m.get(k) ?? []), r]); } return [...m.entries()]; }, [rows, by]);
  return <div className="slf-pane"><p className="slf-hint">{title}</p>
    {groups.length === 0 ? <Empty>{servicing ? 'No student loans on this file.' : 'No debts on this file.'}</Empty> : <table className="table"><thead><tr><th>{servicing ? 'Servicer' : 'Lender / creditor'}</th><th>Accounts</th><th className="num">Balance</th><th>{servicing ? 'Plans · loan status' : 'Status'}</th></tr></thead>
      <tbody>{groups.map(([k, ds]) => <tr key={k}><td><b>{k}</b></td><td>{ds.length}</td><td className="num">{money(ds.reduce((s, d) => s + d.current_balance_minor, 0))}</td>
        <td className="small">{servicing ? [...new Set(ds.map((d) => [d.repayment_plan && label(d.repayment_plan), d.loan_status && label(d.loan_status)].filter(Boolean).join(' · ')).filter(Boolean))].join('; ') || '—'
          : [...new Set(ds.map((d) => label(d.status)))].join(', ')}</td></tr>)}</tbody></table>}</div>;
}

function Validation({ debts, run }: { debts: any[]; run: Run }) {
  const { can } = useApp(); const [dates, setDates] = useState<Record<string, string>>({}); const [notes, setNotes] = useState<Record<string, string>>({});
  const rows = debts.filter((d) => !['withdrawn'].includes(d.status));
  const act = (d: any, body: any, ok: string) => run(async () => { await api(`/crm/debts/${d.id}/validation`, { body: { ...body, ...(notes[d.id]?.trim() ? { notes: notes[d.id].trim() } : {}) } }); setNotes({ ...notes, [d.id]: '' }); }, ok);
  return <div className="slf-pane"><p className="slf-hint">Debt validation: each request opens a 30-day response window for the collector. Responses and lapses are recorded on the file.</p>
    {rows.length === 0 ? <Empty>Add the debts to validate under Debts first.</Empty> : <table className="table"><thead><tr><th>Creditor / collector</th><th className="num">Balance</th><th>Status</th><th>Requested</th><th>Response due</th><th>Response</th>{can('crm.write') && <th>Action</th>}</tr></thead>
      <tbody>{rows.map((d) => { const overdue = d.validation_status === 'requested' && d10(d.validation_due_on) < today(); const day = dates[d.id] ?? today();
        return <tr key={d.id}><td><b>{d.creditor_name}</b>{d.collector_name && <><br /><small className="muted">via {d.collector_name}</small></>}{d.validation_notes && <><br /><small className="muted">{d.validation_notes}</small></>}</td>
          <td className="num">{money(d.current_balance_minor)}</td><td><Badge tone={valTone(d.validation_status)}>{label(d.validation_status)}</Badge></td>
          <td className="nowrap">{d10(d.validation_requested_on) || '—'}</td><td className="nowrap">{d10(d.validation_due_on) ? <span className={overdue ? 'bad-text' : ''}>{d10(d.validation_due_on)}{overdue && ' · past due'}</span> : '—'}</td><td className="nowrap">{d10(d.validation_response_on) || '—'}</td>
          {can('crm.write') && <td><div className="row wrap">
            <input type="date" aria-label={`Date for ${d.creditor_name}`} max={today()} value={day} onChange={(e) => setDates({ ...dates, [d.id]: e.target.value })} />
            <input aria-label={`Note for ${d.creditor_name}`} placeholder="Note (e.g. certified mail #)" value={notes[d.id] ?? ''} onChange={(e) => setNotes({ ...notes, [d.id]: e.target.value })} />
            {['not_requested', 'no_response'].includes(d.validation_status) && <button className="btn sm btn-gold" onClick={() => act(d, { action: 'request', date: day }, 'Validation requested')}>Request validation</button>}
            {['requested', 'no_response'].includes(d.validation_status) && <><button className="btn sm" onClick={() => act(d, { action: 'response', result: 'validated', date: day }, 'Response recorded')}>Validated</button>
              <button className="btn sm" onClick={() => act(d, { action: 'response', result: 'not_validated', date: day }, 'Response recorded')}>Not validated</button></>}
            {d.validation_status === 'requested' && <button className="btn sm btn-ghost" disabled={!overdue} title={overdue ? undefined : `Response window open until ${d10(d.validation_due_on)}`} onClick={() => act(d, { action: 'no_response' }, 'Marked as no response')}>No response</button>}
          </div></td>}</tr>; })}</tbody></table>}</div>;
}

function ProfileCard({ file, onSaved, onError }: { file: any; onSaved: () => void; onError: (e: unknown) => void }) {
  const { can } = useApp(); const c = file.client;
  const people = useLoad(() => api('/crm/assignees').catch(() => []));
  const structure = useLoad(() => api('/tenant/structure').catch(() => ({ businesses: [] })));
  const init = () => ({ first_name: c.first_name ?? '', last_name: c.last_name ?? '', email: c.email ?? '', phone: c.phone ?? '', file_type: c.file_type, business_id: c.business_id ?? '', owner_user_id: c.owner_user_id ?? '',
    secondary_owner_user_id: c.secondary_owner_user_id ?? '', dob: d10(c.dob), ssn: '', address_line1: c.address_line1 ?? '', address_line2: c.address_line2 ?? '', city: c.city ?? '', state: c.state ?? '', postal_code: c.postal_code ?? '', note: '' });
  const [p, setP] = useState(init); const [revealed, setRevealed] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [quick, setQuick] = useState<string | null>(null);
  useEffect(() => { setP(init()); setRevealed(null); }, [c.id, c.updated_at]);
  const ro = !can('crm.write');
  const set = (k: string) => (e: any) => setP({ ...p, [k]: e.target.value });
  const missing = [!p.first_name.trim() && 'first name', !p.phone.trim() && 'phone', !p.dob && 'date of birth'].filter(Boolean) as string[];
  const save = async () => {
    setBusy(true);
    try {
      const nul = (v: string) => (v.trim() === '' ? null : v.trim());
      const body: any = { first_name: p.first_name.trim(), last_name: p.last_name.trim(), email: nul(p.email), phone: nul(p.phone), file_type: p.file_type, business_id: p.business_id || null, secondary_owner_user_id: p.secondary_owner_user_id || null,
        dob: nul(p.dob), address_line1: nul(p.address_line1), address_line2: nul(p.address_line2), city: nul(p.city), state: nul(p.state), postal_code: nul(p.postal_code) };
      if (p.ssn.trim()) body.ssn = p.ssn.trim();
      await api(`/crm/clients/${c.id}/profile`, { method: 'PATCH', body });
      if ((p.owner_user_id || null) !== (c.owner_user_id ?? null)) await api(`/crm/leads/${c.id}`, { method: 'PATCH', body: { owner_user_id: p.owner_user_id || null } });
      if (p.note.trim()) await api(`/crm/leads/${c.id}/activities`, { body: { kind: 'note', body: p.note.trim() } });
      onSaved();
    } catch (e) { onError(e); } finally { setBusy(false); }
  };
  const reveal = async () => {
    const reason = window.prompt('Reason for viewing the full SSN (recorded in the audit log):');
    if (!reason) return;
    try { setRevealed((await api(`/crm/clients/${c.id}/ssn/reveal`, { body: { reason } })).ssn); } catch (e) { onError(e); }
  };
  const canMessage = can('portal.manage') && c.has_portal;
  const sendQuick = async () => { try { await api('/portal/messages', { body: { lead_id: c.id, body: quick!.trim() } }); setQuick(null); onSaved(); } catch (e) { onError(e); } };
  const row = (lbl: string, el: ReactNode) => <label className="slf-field"><span>{lbl}</span>{el}</label>;
  const people2 = (people.data ?? []) as any[];
  return (
    <div className="slf-profile" aria-label="Client profile">
      {quick === null ? <button className="slf-quick" disabled={!canMessage} title={canMessage ? undefined : !c.has_portal ? 'The client has no portal access yet — invite them from Contacts' : 'Requires portal.manage'} onClick={() => setQuick('')}>Quick Message</button>
        : <div className="stack"><textarea aria-label="Quick message to client" rows={3} placeholder="Message to the client's secure portal inbox" value={quick} onChange={(e) => setQuick(e.target.value)} />
          <div className="row"><button className="btn sm btn-gold" disabled={!quick.trim()} onClick={sendQuick}>Send</button><button className="btn sm btn-ghost" onClick={() => setQuick(null)}>Cancel</button></div></div>}
      {row('File Type:', <select aria-label="File type" disabled={ro} value={p.file_type} onChange={set('file_type')}>{FILE_TYPES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>)}
      {row('Company Assignment:', <select aria-label="Company assignment" disabled={ro} value={p.business_id} onChange={set('business_id')}><option value="">— none —</option>{(structure.data?.businesses ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>)}
      {row('Assigned To:', <select aria-label="Assigned to" disabled={ro} value={p.owner_user_id} onChange={set('owner_user_id')}><option value="">— none —</option>{people2.map((u) => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select>)}
      {row('Change Secondary Assignment:', <select aria-label="Secondary assignment" disabled={ro} value={p.secondary_owner_user_id} onChange={set('secondary_owner_user_id')}><option value="">— none —</option>{people2.map((u) => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select>)}
      <div className="slf-field slf-ro"><span>Customer ID:</span><b>{c.client_no}</b></div>
      <div className="form-grid two">
        <Field label="First name *"><input disabled={ro} value={p.first_name} onChange={set('first_name')} /></Field>
        <Field label="Last name"><input disabled={ro} value={p.last_name} onChange={set('last_name')} /></Field>
      </div>
      <Field label="Phone *"><input disabled={ro} type="tel" value={p.phone} onChange={set('phone')} /></Field>
      <Field label="E-Mail"><input disabled={ro} type="email" value={p.email} onChange={set('email')} /></Field>
      <Field label="DOB *"><input disabled={ro} type="date" value={p.dob} onChange={set('dob')} /></Field>
      <Field label="SSN" hint="Stored encrypted. Only the last 4 digits are shown.">
        {c.ssn_masked && <div className="row"><code className="ssn">{revealed ?? c.ssn_masked}</code>{can('crm.pii') && !revealed && <button className="btn sm btn-ghost" onClick={reveal}>Reveal</button>}</div>}
        {!ro && <input aria-label={c.ssn_masked ? 'Replace SSN' : 'SSN'} inputMode="numeric" autoComplete="off" placeholder={c.ssn_masked ? 'Replace SSN (9 digits)' : '9 digits'} value={p.ssn} onChange={set('ssn')} />}
      </Field>
      <Field label="Address"><input disabled={ro} aria-label="Street" placeholder="Street" value={p.address_line1} onChange={set('address_line1')} /><input disabled={ro} aria-label="Apt or suite" placeholder="Apt / suite" value={p.address_line2} onChange={set('address_line2')} /></Field>
      <div className="form-grid three">
        <Field label="City"><input disabled={ro} value={p.city} onChange={set('city')} /></Field>
        <Field label="State"><input disabled={ro} maxLength={2} value={p.state} onChange={set('state')} /></Field>
        <Field label="ZIP"><input disabled={ro} inputMode="numeric" value={p.postal_code} onChange={set('postal_code')} /></Field>
      </div>
      <div className="slf-sect">Income / Expenses</div>
      <div className="cf-money">
        <div><span>Income</span><b>{money(file.budget.income_minor)}</b></div>
        <div><span>Expenses</span><b>{money(file.budget.expenses_minor)}</b></div>
        <div><span>Net</span><b className={file.budget.net_minor < 0 ? 'bad-text' : 'ok-text'}>{money(file.budget.net_minor)}</b></div>
      </div>
      {!ro && <Field label="Notes"><textarea rows={3} placeholder="Add a note…" value={p.note} onChange={set('note')} /></Field>}
      {!ro && <button className="btn btn-gold wide" disabled={busy || missing.length > 0} title={missing.length ? `Required: ${missing.join(', ')}` : undefined} onClick={save}>{busy ? 'Saving…' : 'Save Profile'}</button>}
      {!ro && missing.length > 0 && <p className="small bad-text">Required: {missing.join(', ')}</p>}
      <p className="muted small">Created {when(c.created_at)} · Updated {when(c.updated_at)}</p>
    </div>
  );
}

function AddAlert({ leadId, onDone, onCancel, onError }: { leadId: string; onDone: () => void; onCancel: () => void; onError: (e: unknown) => void }) {
  const [body, setBody] = useState(''); const [severity, setSeverity] = useState('info');
  return <div className="slf-addalert row wrap"><input aria-label="Alert text" placeholder="Alert shown to anyone who opens this file" value={body} onChange={(e) => setBody(e.target.value)} />
    <select aria-label="Alert severity" value={severity} onChange={(e) => setSeverity(e.target.value)}><option value="info">info</option><option value="warning">warning</option><option value="critical">critical</option></select>
    <button className="btn sm btn-gold" disabled={!body.trim()} onClick={async () => { try { await api(`/crm/clients/${leadId}/alerts`, { body: { body: body.trim(), severity } }); onDone(); } catch (e) { onError(e); } }}>Save alert</button>
    <button className="btn sm btn-ghost" onClick={onCancel}>Cancel</button></div>;
}

function Debts({ leadId, debts, run, only, defaultKind = 'credit_card', dv }: { leadId: string; debts: any[]; run: Run; only?: (d: any) => boolean; defaultKind?: string; dv: boolean }) {
  const { can } = useApp();
  const blank = { kind: defaultKind, creditor_name: '', collector_name: '', account_last4: '', current_balance: '', original_balance: '', apr: '', monthly_payment: '', servicer: '', loan_program: '', repayment_plan: '', loan_status: '' };
  const [d, setD] = useState<any>(null);
  const list = only ? debts.filter(only) : debts;
  const student = d?.kind?.startsWith('student_loan');
  const add = () => run(async () => {
    const body: any = { kind: d.kind, creditor_name: d.creditor_name.trim(), current_balance_minor: toMinor(d.current_balance) };
    if (d.collector_name.trim()) body.collector_name = d.collector_name.trim();
    if (d.account_last4) body.account_last4 = d.account_last4;
    if (d.original_balance) body.original_balance_minor = toMinor(d.original_balance);
    if (d.apr) body.apr_bp = Math.round(Number(d.apr) * 100);
    if (d.monthly_payment) body.monthly_payment_minor = toMinor(d.monthly_payment);
    if (student) for (const k of ['servicer', 'loan_program', 'repayment_plan', 'loan_status']) if (d[k]) body[k] = d[k];
    await api(`/crm/clients/${leadId}/debts`, { body }); setD(null);
  }, 'Debt added');
  return <div className="slf-pane">
    {can('crm.write') && !d && <div className="row"><button className="btn sm btn-gold" onClick={() => setD(blank)}>{defaultKind.startsWith('student_loan') ? 'Add loan' : 'Add debt'}</button></div>}
    {d && <div className="note"><div className="form-grid">
      <Field label="Type"><select aria-label="Debt type" value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value, loan_program: '' })}>{DEBT_KINDS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
      <Field label={student ? 'Lender / holder *' : 'Creditor *'}><input value={d.creditor_name} onChange={(e) => setD({ ...d, creditor_name: e.target.value })} /></Field>
      <Field label="Collector / agency"><input value={d.collector_name} onChange={(e) => setD({ ...d, collector_name: e.target.value })} /></Field>
      <Field label="Account — last 4 only" hint="Full account numbers are never stored."><input inputMode="numeric" maxLength={4} value={d.account_last4} onChange={(e) => setD({ ...d, account_last4: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="Current balance *"><input inputMode="decimal" placeholder="0.00" value={d.current_balance} onChange={(e) => setD({ ...d, current_balance: e.target.value })} /></Field>
      <Field label="Original balance"><input inputMode="decimal" value={d.original_balance} onChange={(e) => setD({ ...d, original_balance: e.target.value })} /></Field>
      <Field label={student ? 'Interest rate %' : 'APR %'}><input inputMode="decimal" value={d.apr} onChange={(e) => setD({ ...d, apr: e.target.value })} /></Field>
      <Field label="Monthly payment"><input inputMode="decimal" value={d.monthly_payment} onChange={(e) => setD({ ...d, monthly_payment: e.target.value })} /></Field>
      {student && <>
        <Field label="Servicer"><input value={d.servicer} onChange={(e) => setD({ ...d, servicer: e.target.value })} /></Field>
        <Field label="Loan program"><select aria-label="Loan program" value={d.loan_program} onChange={(e) => setD({ ...d, loan_program: e.target.value })}><option value="">—</option>{LOAN_PROGRAMS.filter((x) => (d.kind === 'student_loan_private' ? x === 'private' : x !== 'private')).map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
        <Field label="Repayment plan"><select aria-label="Repayment plan" value={d.repayment_plan} onChange={(e) => setD({ ...d, repayment_plan: e.target.value })}><option value="">—</option>{['standard', 'graduated', 'extended', 'income_driven', 'other'].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
        <Field label="Loan status"><select aria-label="Loan status" value={d.loan_status} onChange={(e) => setD({ ...d, loan_status: e.target.value })}><option value="">—</option>{LOAN_STATUSES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
      </>}
    </div>
      <div className="row"><button className="btn btn-gold" disabled={d.creditor_name.trim().length < 2 || !(toMinor(d.current_balance) >= 0)} onClick={add}>Save</button><button className="btn btn-ghost" onClick={() => setD(null)}>Cancel</button></div></div>}
    {list.length === 0 ? <Empty>Nothing recorded yet.</Empty> :
      <table className="table"><thead><tr><th>Creditor</th><th>Type</th><th>Acct</th><th className="num">Balance</th><th className="num">Rate</th><th>Detail</th><th>Status</th>{dv && <th>Validation</th>}{can('crm.write') && <th />}</tr></thead>
        <tbody>{list.map((x) => <tr key={x.id}><td><b>{x.creditor_name}</b>{x.collector_name && <><br /><small className="muted">via {x.collector_name}</small></>}</td><td>{label(x.kind)}</td><td>{x.account_last4 ? `…${x.account_last4}` : '—'}</td>
          <td className="num">{money(x.current_balance_minor)}{x.enrolled_balance_minor != null && x.enrolled_balance_minor !== x.current_balance_minor && <><br /><small className="muted">enrolled {money(x.enrolled_balance_minor)}</small></>}</td>
          <td className="num">{x.apr_bp != null ? `${(x.apr_bp / 100).toFixed(2)}%` : '—'}</td>
          <td className="small">{x.kind.startsWith('student_loan') ? [x.servicer, x.loan_program && label(x.loan_program), x.repayment_plan && label(x.repayment_plan), x.loan_status && label(x.loan_status)].filter(Boolean).join(' · ') : x.delinquency_days ? `${x.delinquency_days} days late` : ''}</td>
          <td><Badge tone={debtTone(x.status)}>{label(x.status)}</Badge></td>
          {dv && <td><Badge tone={valTone(x.validation_status)}>{label(x.validation_status)}</Badge></td>}
          {can('crm.write') && <td>{x.status === 'pending_review' && <button className="btn sm btn-ghost" onClick={() => run(() => api(`/crm/debts/${x.id}`, { method: 'PATCH', body: { status: 'excluded' } }), 'Debt excluded')}>Exclude</button>}
            {x.status === 'excluded' && <button className="btn sm btn-ghost" onClick={() => run(() => api(`/crm/debts/${x.id}`, { method: 'PATCH', body: { status: 'pending_review' } }))}>Include</button>}</td>}</tr>)}</tbody></table>}
  </div>;
}

function Budget({ leadId, budget, run }: { leadId: string; budget: any; run: Run }) {
  const { can } = useApp(); const [b, setB] = useState({ direction: 'income', category: 'wages', label: '', amount: '' });
  const cats = b.direction === 'income' ? INCOME : EXPENSE;
  const lines = (dir: string) => budget.items.filter((i: any) => i.direction === dir);
  return <div className="slf-pane"><p className="slf-hint">Budget analysis: monthly income and expenses. Program deposits must fit inside the surplus.</p>
    <div className="stat-grid wide"><Stat label="Monthly income" value={money(budget.income_minor)} /><Stat label="Monthly expenses" value={money(budget.expenses_minor)} />
      <Stat label="Available for program" value={money(budget.net_minor)} tone={budget.net_minor < 0 ? 'bad' : undefined} /></div>
    {can('crm.write') && <div className="row wrap">
      <select aria-label="Income or expense" value={b.direction} onChange={(e) => setB({ ...b, direction: e.target.value, category: e.target.value === 'income' ? 'wages' : 'housing' })}><option value="income">Income</option><option value="expense">Expense</option></select>
      <select aria-label="Budget category" value={b.category} onChange={(e) => setB({ ...b, category: e.target.value })}>{cats.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select>
      <input aria-label="Budget line label" placeholder="Label (e.g. Rent)" value={b.label} onChange={(e) => setB({ ...b, label: e.target.value })} />
      <input aria-label="Monthly amount" inputMode="decimal" placeholder="Monthly amount" value={b.amount} onChange={(e) => setB({ ...b, amount: e.target.value })} />
      <button className="btn" disabled={!b.label.trim() || !(toMinor(b.amount) >= 0)} onClick={() => run(async () => { await api(`/crm/clients/${leadId}/budget`, { body: { direction: b.direction, category: b.category, label: b.label.trim(), amount_minor: toMinor(b.amount) } }); setB({ ...b, label: '', amount: '' }); })}>Add line</button>
    </div>}
    <div className="cf-two">{(['income', 'expense'] as const).map((dir) => <div key={dir}><h4>{dir === 'income' ? 'Income' : 'Expenses'}</h4>
      {lines(dir).length === 0 ? <p className="muted small">None.</p> : <table className="table"><tbody>{lines(dir).map((i: any) => <tr key={i.id}><td>{i.label}<br /><small className="muted">{label(i.category)}</small></td><td className="num">{money(i.amount_minor)}</td>
        {can('crm.write') && <td><button className="btn sm btn-ghost" aria-label={`Remove ${i.label}`} onClick={() => run(() => api(`/crm/budget/${i.id}`, { method: 'DELETE' }))}>Remove</button></td>}</tr>)}</tbody></table>}</div>)}</div>
  </div>;
}

function Program({ leadId, file, run }: { leadId: string; file: any; run: Run }) {
  const { can } = useApp(); const e = file.enrollment;
  const eligible = file.debts.filter((d: any) => d.status === 'pending_review');
  const [form, setForm] = useState<any>(null); const [reason, setReason] = useState('');
  const open = e && ['draft', 'active', 'paused'].includes(e.status);
  const start = () => setForm({ program: file.client.file_type === 'student_loan' ? 'student_loan' : file.client.file_type === 'mca_debt_resolution' ? 'mca_debt_resolution' : 'debt_settlement',
    term_months: '36', first_deposit_date: new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10), deposit: '', fee_pct: '25', debt_ids: eligible.map((d: any) => d.id), override: '' });
  const selTotal = form ? eligible.filter((d: any) => form.debt_ids.includes(d.id)).reduce((s: number, d: any) => s + d.current_balance_minor, 0) : 0;
  const dep = form ? toMinor(form.deposit) : 0;
  const fits = !!form && dep > 0 && file.budget.items.length > 0 && file.budget.net_minor >= dep;
  const act = (a: string, past: string, body: any = {}) => run(() => api(`/crm/enrollments/${e.id}/${a}`, { body }), `Enrollment ${past}`);
  return <div className="slf-pane"><p className="slf-hint">Enrollment and deposit schedule. Fees are earned only on settled debts.</p>
    {!open && !form && <>
      {e && <p className="muted">Previous enrollment {label(e.status)}{e.cancel_reason ? ` — ${e.cancel_reason}` : ''}.</p>}
      {eligible.length === 0 ? <Empty>Add the client's debts first; enrollment uses debts that are pending review.</Empty>
        : can('crm.write') && <button className="btn btn-gold" onClick={start}>Create enrollment</button>}</>}
    {form && <div className="note">
      <div className="form-grid">
        <Field label="Program"><select aria-label="Program" value={form.program} onChange={(x) => setForm({ ...form, program: x.target.value })}><option value="debt_settlement">Debt settlement</option><option value="student_loan">Student loan</option><option value="mca_debt_resolution">MCA debt resolution</option></select></Field>
        <Field label="Term (months)"><input type="number" min={3} max={84} value={form.term_months} onChange={(x) => setForm({ ...form, term_months: x.target.value })} /></Field>
        <Field label="First deposit"><input type="date" value={form.first_deposit_date} onChange={(x) => setForm({ ...form, first_deposit_date: x.target.value })} /></Field>
        <Field label="Monthly deposit"><input inputMode="decimal" placeholder="0.00" value={form.deposit} onChange={(x) => setForm({ ...form, deposit: x.target.value })} /></Field>
        <Field label="Fee % of each settled debt" hint="Earned only when a debt is settled with the client's authorization."><input inputMode="decimal" value={form.fee_pct} onChange={(x) => setForm({ ...form, fee_pct: x.target.value })} /></Field>
      </div>
      <h4>Debts to enroll — {money(selTotal)}</h4>
      <div className="stack">{eligible.map((d: any) => <label key={d.id} className="check"><input type="checkbox" checked={form.debt_ids.includes(d.id)} onChange={(x) => setForm({ ...form, debt_ids: x.target.checked ? [...form.debt_ids, d.id] : form.debt_ids.filter((i: string) => i !== d.id) })} /> {d.creditor_name} — {money(d.current_balance_minor)}</label>)}</div>
      {dep > 0 && <p className={fits ? 'ok-text' : 'bad-text'}>{file.budget.items.length === 0 ? 'No budget on file — complete Budget Analysis, or give an override reason.' : fits ? `Fits the budget: ${money(dep)} of ${money(file.budget.net_minor)} monthly surplus.` : `Exceeds the monthly surplus of ${money(file.budget.net_minor)}.`}</p>}
      {dep > 0 && !fits && <Field label="Affordability override reason (audited)"><input value={form.override} onChange={(x) => setForm({ ...form, override: x.target.value })} /></Field>}
      <div className="row"><button className="btn btn-gold" disabled={!form.debt_ids.length || !(dep > 0) || (!fits && form.override.trim().length < 10)} onClick={() => run(async () => {
        await api(`/crm/clients/${leadId}/enrollment`, { body: { program: form.program, term_months: Number(form.term_months), first_deposit_date: form.first_deposit_date, monthly_deposit_minor: dep,
          fee_bp: Math.round(Number(form.fee_pct) * 100), debt_ids: form.debt_ids, ...(fits ? {} : { affordability_override_reason: form.override.trim() }) } });
        setForm(null);
      }, 'Enrollment drafted')}>Save draft enrollment</button><button className="btn btn-ghost" onClick={() => setForm(null)}>Cancel</button></div>
    </div>}
    {open && <>
      <div className="row between wrap"><div><b>{label(e.program)}</b> <Badge tone={e.status === 'active' ? 'ok' : e.status === 'paused' ? 'warn' : 'muted'}>{e.status}</Badge>
        <p className="muted small">{e.term_months} × {money(e.monthly_deposit_minor)} from {d10(e.first_deposit_date)} · fee {(e.fee_bp / 100).toFixed(2)}% of each settled debt · enrolled {money(e.enrolled_debt_minor)}</p></div>
        {can('crm.write') && <div className="row wrap">
          {e.status === 'draft' && <button className="btn btn-gold" onClick={() => act('activate', 'activated')}>Activate</button>}
          {e.status === 'active' && <button className="btn" onClick={() => act('pause', 'paused')}>Pause</button>}
          {e.status === 'paused' && <button className="btn" onClick={() => act('resume', 'resumed')}>Resume</button>}
          <input aria-label="Cancellation reason" placeholder="Cancellation reason" value={reason} onChange={(x) => setReason(x.target.value)} />
          <button className="btn btn-warn" disabled={reason.trim().length < 3} onClick={() => act('cancel', 'cancelled', { reason: reason.trim() })}>Cancel enrollment</button></div>}
      </div>
      <div className="stat-grid wide"><Stat label="Saved (cleared)" value={money(file.savings.cleared_minor)} /><Stat label="Still scheduled" value={money(file.savings.scheduled_minor)} />
        <Stat label="Committed to settlements" value={money(file.savings.committed_minor)} /><Stat label="Fees earned" value={money(file.savings.fees_earned_minor)} /></div>
      <table className="table"><thead><tr><th>#</th><th>Due</th><th className="num">Amount</th><th>Status</th>{can('finance.post') && e.status === 'active' && <th>Record</th>}</tr></thead>
        <tbody>{file.deposits.map((x: any) => <tr key={x.id}><td>{x.seq}</td><td>{d10(x.due_date)}</td><td className="num">{money(x.amount_minor)}</td>
          <td><Badge tone={x.status === 'cleared' ? 'ok' : x.status === 'returned' ? 'bad' : 'muted'}>{x.status}</Badge></td>
          {can('finance.post') && e.status === 'active' && <td>{x.status === 'scheduled' && <span className="row">{(['cleared', 'returned', 'skipped'] as const).map((s) => <button key={s} className="btn sm btn-ghost" onClick={() => run(() => api(`/crm/deposits/${x.id}/status`, { body: { status: s } }), `Deposit #${x.seq} ${s}`)}>{s}</button>)}</span>}</td>}</tr>)}</tbody></table>
    </>}
  </div>;
}

function Settlements({ file, run }: { file: any; run: Run }) {
  const { can } = useApp();
  const negotiable = file.debts.filter((d: any) => ['enrolled', 'in_negotiation'].includes(d.status));
  const [o, setO] = useState<any>(null); const [accepting, setAccepting] = useState<string | null>(null); const [auth, setAuth] = useState({ method: 'recorded_call', ref: '' });
  return <div className="slf-pane"><p className="slf-hint">Settlement offers. Accepting requires the client's recorded authorization and enough projected savings.</p>
    {file.enrollment?.status !== 'active' && <p className="muted small">Settlements can be accepted once the enrollment is active.</p>}
    {can('crm.write') && negotiable.length > 0 && !o && <div className="row"><button className="btn sm btn-gold" onClick={() => setO({ debt_id: negotiable[0].id, amount: '', installments: '1', first: '', expires: '', notes: '' })}>Record offer</button></div>}
    {o && <div className="note"><div className="form-grid">
      <Field label="Debt"><select aria-label="Debt" value={o.debt_id} onChange={(e) => setO({ ...o, debt_id: e.target.value })}>{negotiable.map((d: any) => <option key={d.id} value={d.id}>{d.creditor_name} — {money(d.current_balance_minor)}</option>)}</select></Field>
      <Field label="Settlement amount"><input inputMode="decimal" value={o.amount} onChange={(e) => setO({ ...o, amount: e.target.value })} /></Field>
      <Field label="Payments"><input type="number" min={1} max={60} value={o.installments} onChange={(e) => setO({ ...o, installments: e.target.value })} /></Field>
      <Field label="First payment"><input type="date" value={o.first} onChange={(e) => setO({ ...o, first: e.target.value })} /></Field>
      <Field label="Offer expires"><input type="date" value={o.expires} onChange={(e) => setO({ ...o, expires: e.target.value })} /></Field>
      <Field label="Internal notes (not shown to the client)"><input value={o.notes} onChange={(e) => setO({ ...o, notes: e.target.value })} /></Field>
    </div><div className="row"><button className="btn btn-gold" disabled={!(toMinor(o.amount) > 0) || !o.first} onClick={() => run(async () => {
      await api(`/crm/debts/${o.debt_id}/offers`, { body: { amount_minor: toMinor(o.amount), installments: Number(o.installments), first_payment_date: o.first, ...(o.expires ? { expires_on: o.expires } : {}), ...(o.notes.trim() ? { notes: o.notes.trim() } : {}) } });
      setO(null);
    }, 'Offer recorded')}>Save offer</button><button className="btn btn-ghost" onClick={() => setO(null)}>Cancel</button></div></div>}
    {file.offers.length === 0 ? <Empty>No settlement offers yet.</Empty> :
      <table className="table"><thead><tr><th>Creditor</th><th className="num">Offer</th><th>Terms</th><th>Funding</th><th>Status</th><th /></tr></thead>
        <tbody>{file.offers.map((x: any) => <tr key={x.id}><td>{x.creditor_name}</td>
          <td className="num">{money(x.amount_minor)}{x.funding?.savings_pct_of_balance != null && <><br /><small className="muted">{x.funding.savings_pct_of_balance}% off</small></>}</td>
          <td className="small">{x.installments} payment(s) from {d10(x.first_payment_date)}{x.expires_on && <><br />expires {d10(x.expires_on)}</>}</td>
          <td className="small">{x.funding ? <span className={x.funding.covered ? 'ok-text' : 'bad-text'}>{x.funding.covered ? 'Covered' : 'Short'}: {money(x.funding.projected_minor)} projected vs {money(x.funding.required_minor)} needed (incl. {money(x.funding.fee_minor)} fee)</span>
            : x.status === 'accepted' ? <>fee {money(x.fee_minor)} · {label(x.client_authorization_method ?? '')}</> : '—'}</td>
          <td><Badge tone={x.status === 'accepted' ? 'ok' : x.status === 'proposed' ? 'gold' : 'muted'}>{x.status}</Badge></td>
          <td>{x.status === 'accepted' && can('crm.write') && (x.first_payment_made_on
            ? <small className="muted">First payment {d10(x.first_payment_made_on)}{x.fee_collected_at ? ' · fee collected' : ' · fee collectable'}</small>
            : <button className="btn sm" title="Record the client's first payment to the creditor under this settlement — this makes the fee collectable" onClick={() => run(() => api(`/crm/offers/${x.id}/first-payment`, { body: {} }), 'First payment recorded')}>Record first payment</button>)}
            {x.status === 'proposed' && can('crm.write') && (accepting === x.id
            ? <span className="row wrap"><select aria-label="Client authorization" value={auth.method} onChange={(e) => setAuth({ ...auth, method: e.target.value })}><option value="recorded_call">Recorded call</option><option value="signed_document">Signed document</option></select>
              <input aria-label="Authorization reference" placeholder="Call ID / document ref" value={auth.ref} onChange={(e) => setAuth({ ...auth, ref: e.target.value })} />
              <button className="btn sm btn-gold" disabled={auth.ref.trim().length < 3} onClick={() => run(async () => { await api(`/crm/offers/${x.id}/accept`, { body: { authorization_method: auth.method, authorization_reference: auth.ref.trim() } }); setAccepting(null); setAuth({ method: 'recorded_call', ref: '' }); }, 'Settlement accepted')}>Confirm</button>
              <button className="btn sm btn-ghost" onClick={() => setAccepting(null)}>Cancel</button></span>
            : <span className="row"><button className="btn sm" disabled={file.enrollment?.status !== 'active' || x.funding?.covered === false} title={x.funding?.covered === false ? 'Projected savings do not cover this offer' : file.enrollment?.status !== 'active' ? 'Activate the enrollment first' : undefined} onClick={() => setAccepting(x.id)}>Accept…</button>
              <button className="btn sm btn-ghost" onClick={() => run(() => api(`/crm/offers/${x.id}/reject`, { body: {} }), 'Offer rejected')}>Reject</button></span>)}</td></tr>)}</tbody></table>}
    <p className="muted small">Clients can also approve offers in the client portal; that approval is recorded as their authorization.</p>
  </div>;
}
