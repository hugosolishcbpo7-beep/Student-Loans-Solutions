/**
 * Client Dashboard — the client file for Student Loan, Debt Validation and other debt-relief files.
 * Layout follows the SLF CRM client dashboard: identity + profile on the left; module bar, action bar and record
 * tabs on the right. Every figure is live; actions that are not built yet are shown disabled with the reason.
 */
import { useLayout, CustomFieldsPanel } from '../components/CustomFields';
import { PaymentCards, Emails, ServiceInfo, AgreementFromCrm } from './ClientService';
import { BudgetAnalysis, DebtsBoard, EnrollmentPlan, LoanPrograms, ClientSnapshot } from './ClientPrograms';
import { StudentLoansTab } from './StudentLoans';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { liveSync } from '../live';
import { applyClientTabs, CustomTab, TabsEditor } from '../components/ClientTabs';
const PdfPages = lazy(() => import('../components/PdfPages'));
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom';
import { api, download, money, tenantHeaders, when } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, Ring3D, statusTone, useLoad } from '../components/ui';
import { caseTone } from './Cases';
import { AGREEMENT_LABEL, agreementTone } from '../agreementStatus';

const FILE_TYPES: [string, string][] = [['general', 'General'], ['student_loan', 'Student Loan'], ['debt_settlement', 'Debt Settlement'], ['debt_validation', 'Debt Validation'], ['mca_financing', 'MCA Financing'],
  ['mca_debt_resolution', 'MCA Debt Resolution'], ['auto_refinance', 'Auto Refinance'], ['medical_bills', 'Medical Bills'], ['personal_loan', 'Personal Loan']];
const BRANDS: Record<string, [string, string]> = { student_loan: ['SLF CRM', 'Student Loan Forgiveness'], debt_validation: ['DV CRM', 'Debt Validation'],
  debt_settlement: ['DS CRM', 'Debt Settlement'], mca_debt_resolution: ['MCA CRM', 'MCA Debt Resolution'], mca_financing: ['MCA CRM', 'MCA Financing'] };
const LEAD_STATUSES: [string, string][] = [['new', 'New Lead'], ['contacted', 'Contacted'], ['qualified', 'Qualified'], ['converted', 'Converted'], ['lost', 'Lost']];
const label = (s: string) => (s ?? '').replace(/_/g, ' ');
const toMinor = (s: string) => { const n = Number(String(s).replace(/[$,\s]/g, '')); return String(s).trim() !== '' && Number.isFinite(n) ? Math.round(n * 100) : NaN; };
const d10 = (v: any) => (v ? String(v).slice(0, 10) : '');
const today = () => new Date().toISOString().slice(0, 10);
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

type View = 'history' | 'calls' | 'emails' | 'notes' | 'emarketing' | 'sms' | 'docs' | 'service' | 'loan_programs' | 'events' | 'tasks' | 'alerts' | 'cards' | 'bank' | 'debts' | 'loans' | 'lenders' | 'servicing'
  | 'validation' | 'budget' | 'program' | 'settlements' | 'applications' | `x-${string}`;
const TABS: [View, string][] = [['history', 'History'], ['calls', 'Calls'], ['emails', 'Emails'], ['notes', 'Notes'], ['emarketing', 'E-Marketing'], ['sms', 'SMS'], ['docs', 'Docs'], ['service', 'Agreement Info'],
  ['events', 'Events'], ['tasks', 'Tasks'], ['loan_programs', 'Loan Programs'], ['cards', 'Credit Cards'], ['bank', 'Bank Accounts'], ['debts', 'Debts'], ['loans', 'Loans'], ['lenders', 'Lenders'], ['servicing', 'Servicing'], ['alerts', 'Alerts']];
const VIEWS = new Set<View>([...TABS.map(([k]) => k), 'validation', 'budget', 'program', 'settlements', 'applications']);
const EVENT_KINDS = ['profile', 'status_change', 'system', 'debt', 'budget', 'enrollment', 'settlement', 'alert', 'document'];

export default function ClientFile() {
  const { id = '' } = useParams(); const nav = useNavigate(); const { can } = useApp();
  const f = useLoad(() => api(`/crm/clients/${id}/file`), [id]);
  const favs = useLoad(() => api('/crm/favorites').catch(() => []), [id]);
  // The open tab is part of the address (?tab=docs), so a reload or an app update never moves you to another tab.
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab') ?? '';
  const view: View = VIEWS.has(tabParam as View) || /^x-[a-z0-9-]+$/.test(tabParam) ? (tabParam as View) : 'history';
  // client tabs as the super admin arranged them (System Designer "tabs/clientfile"): names, order, hidden, added tabs
  const tabCfg = useLoad(() => api<any>('/designer/effective/tabs/clientfile').then((r) => r.effective?.items ?? []).catch(() => []));
  const [tabEdit, setTabEdit] = useState(false);
  // other screens (e.g. Enrollment → ⚙ Customize → Edit client tabs) open the tabs editor too
  useEffect(() => { const h = () => setTabEdit(true); window.addEventListener('aeth:edit-tabs', h); return () => window.removeEventListener('aeth:edit-tabs', h); }, []);
  const setView = (v: View) => setParams((p) => { const n = new URLSearchParams(p); if (v === 'history') n.delete('tab'); else n.set('tab', v); return n; }, { replace: true });
  const [q, setQ] = useState('');
  const [err, setErr] = useState<unknown>(null); const [msg, setMsg] = useState('');
  const [alerting, setAlerting] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);
  const leadLayout = useLayout('leads');
  const [tick, setTick] = useState(0);
  const run: Run = async (fn, ok) => { setErr(null); setMsg(''); try { await fn(); if (ok) setMsg(ok); f.reload(); favs.reload(); setTick((t) => t + 1); } catch (e) { setErr(e); } };
  useEffect(() => { setQ(''); }, [id]);
  if (f.error) return <div><ErrorNote error={f.error} /><Link to="/crm">← Back to Contacts</Link></div>;
  if (!f.data) return <p className="muted">Loading client dashboard…</p>;
  const { client: c } = f.data; const dv = c.file_type === 'debt_validation';
  const [brand, sub] = BRANDS[c.file_type] ?? ['Aetherion CRM', FILE_TYPES.find(([k]) => k === c.file_type)?.[1] ?? 'Client file'];
  const showPrograms = c.file_type === 'student_loan' || f.data.debts.some((d: any) => d.kind === 'student_loan_federal');
  const baseTabs = TABS.filter(([k]) => k !== 'loan_programs' || showPrograms);
  const tabs: [View, string][] = dv ? [...baseTabs.slice(0, 1), ['validation', 'Validation'], ...baseTabs.slice(1)] : baseTabs;
  const tabRows = applyClientTabs(tabs, tabCfg.data ?? undefined);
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
    // no federal loans on file yet: open the Loans tab (upload the FSA aid file there) instead of showing an error
    ...(showPrograms ? [['Retrieve Loans and Programs', () => ((f.data as any)?.debts ?? []).some((d: any) => d.kind === 'student_loan_federal' && !['paid_off', 'withdrawn', 'excluded'].includes(d.status) && Number(d.current_balance_minor) > 0)
      ? run(async () => { await api(`/crm/clients/${id}/loan-programs/calculate`, { body: {} }); setView('loan_programs'); }, 'Loan programs calculated')
      : (setView('loans'), run(async () => undefined, 'Upload the client\'s StudentAid.gov aid file (Upload NSLDS Loan File) or add the loans, then Retrieve Loans and Programs')), can('crm.write'), 'loan_programs'] as [string, () => void, boolean, View]] : []),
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
        {showPrograms && <ClientSnapshot leadId={id} refreshKey={tick} />}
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
          <div className="slf-tabs" role="tablist" aria-label="Client records">{tabRows.filter((r) => !r.hidden || r.view === view).map((r) => <button key={r.view} role="tab" aria-selected={view === r.view} className={view === r.view ? 'on' : ''} onClick={() => setView(r.view as View)}>{r.label}</button>)}
            {can('designer.publish') && <button type="button" className="slf-tabs-edit" title="Customize the client tabs (super admin)" aria-label="Customize the client tabs" onClick={() => setTabEdit(true)}>⚙ Edit tabs</button>}</div>
          {tabEdit && <TabsEditor rows={tabRows} onClose={() => setTabEdit(false)} onSaved={() => { setTabEdit(false); tabCfg.reload(); setMsg('Client tabs updated for everyone'); }} />}
          {view.startsWith('x-')
            ? <CustomTab view={view} label={tabRows.find((r) => r.view === view)?.label ?? 'Custom tab'} layout={leadLayout} record={c} canEdit={can('crm.write')} canDesign={can('designer.publish')}
                save={(custom) => api(`/crm/leads/${id}`, { method: 'PATCH', body: { custom } }).then(() => f.reload())} onChanged={() => f.reload()} />
            : <RecordView view={view} file={f.data} q={q} run={run} onError={setErr} leadId={id} tick={tick}
            goTo={(v) => { if (v === 'profile') { profileRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); profileRef.current?.querySelector<HTMLElement>('input, select')?.focus(); } else setView(v as View); }} />}
        </div>
      </section>
    </div>
  );
}

function RecordView({ view, file, q, run, onError, leadId, goTo, tick }: { view: View; file: any; q: string; run: Run; onError: (e: unknown) => void; leadId: string; goTo: (v: string) => void; tick: number }) {
  const { can } = useApp(); const nav = useNavigate(); const c = file.client; const leadLayout = useLayout('leads');
  switch (view) {
    case 'history': return <Activity title="Full activity history for this client." items={file.history} q={q} leadId={leadId} composer="note" onChange={() => run(async () => undefined)} onError={onError} />;
    case 'calls': return <Activity title="Calls with this client." items={file.history} kinds={['call']} q={q} leadId={leadId} composer="call" onChange={() => run(async () => undefined)} onError={onError} />;
    case 'emails': return <><Emails leadId={leadId} client={c} run={run} />
      <Activity title="Email activity on this file (sent emails and logged email notes)." items={file.history} kinds={['email']} q={q} leadId={leadId} composer="email" onChange={() => run(async () => undefined)} onError={onError} /></>;
    case 'service': return <ServiceInfo leadId={leadId} run={run} fileType={c.file_type} />;
    case 'loan_programs': return <LoanPrograms leadId={leadId} run={run} refreshKey={tick} debts={file.debts} />;
    case 'notes': return <Activity title="Notes and meetings." items={file.history} kinds={['note', 'meeting']} q={q} leadId={leadId} composer="note" onChange={() => run(async () => undefined)} onError={onError} />;
    case 'sms': return <><SmsComposer leadId={leadId} phone={c.phone} run={run} />
      <Activity title="Text messages for this client." items={file.history} kinds={['sms']} q={q} leadId={leadId} onChange={() => run(async () => undefined)} onError={onError} /></>;
    case 'events': return <Activity title="System events: profile, status, debts, budget, program, settlements, alerts." items={file.history} kinds={EVENT_KINDS} q={q} leadId={leadId} onChange={() => run(async () => undefined)} onError={onError} />;
    case 'emarketing': return <div className="slf-pane"><p className="slf-hint">Marketing attribution and consent for this client.</p>
      <div className="slf-kv"><span>Source</span><b>{c.source ?? '—'}</b><span>Campaign</span><b>{c.campaign_name ?? '—'}</b><span>Marketing consent</span><b>{c.consent_marketing ? 'Given' : 'Not given — do not market'}</b></div>
      <Link className="slf-link" to="/marketing">Open E-Marketing →</Link></div>;
    case 'docs': return <div className="slf-pane"><p className="slf-hint">Documents and agreements on this client's file.</p>
      <AgreementFromCrm key={file.agreements.length} leadId={leadId} run={run} goTo={goTo} />
      <h4>E-sign documents</h4>{file.agreements.length === 0 ? <Empty>No agreements yet. Generate one above.</Empty> : <EsignDocs rows={file.agreements} onError={onError} />}
      <h4>Documents</h4>{can('docs.write') && <UploadDoc leadId={leadId} run={run} />}{file.documents.length === 0 ? <Empty>No documents on this file.</Empty> : <table className="table"><tbody>{file.documents.map((d: any) => <tr key={d.id}><td>{d.name}<br /><small className="muted">{label(d.category)} · v{d.version}</small></td><td>{when(d.created_at)}</td>
        <td>{can('docs.read') && <button className="btn sm btn-ghost" onClick={() => download(`/documents/${d.id}/download`, d.name).catch(onError)}>Download</button>}</td></tr>)}</tbody></table>}
      <Link className="slf-link" to="/agreements">Open Agreement Center →</Link></div>;
    case 'tasks': return <div className="slf-pane">{file.tasks.length === 0 ? <Empty>No tasks for this client.</Empty> : <table className="table"><thead><tr><th>Task</th><th>Due</th><th>Status</th></tr></thead>
      <tbody>{file.tasks.map((t: any) => <tr key={t.id}><td>{t.title}</td><td>{when(t.due_at)}</td><td><Badge tone={statusTone(t.status)}>{t.status}</Badge></td></tr>)}</tbody></table>}<Link className="slf-link" to="/tasks">Open Tasks →</Link></div>;
    case 'alerts': return <div className="slf-pane">{file.alerts.length === 0 ? <Empty>No open alerts. Use “Add Alert” to warn anyone who opens this file.</Empty>
      : <ul className="slf-rows">{file.alerts.map((a: any) => <li key={a.id}><Badge tone={a.severity === 'critical' ? 'bad' : a.severity === 'warning' ? 'warn' : 'blue'}>{a.severity}</Badge> {a.body} <time>{when(a.created_at)}</time></li>)}</ul>}</div>;
    case 'cards': return <PaymentCards leadId={leadId} client={c} run={run} onError={onError} />;
    case 'bank': return <BankAccounts leadId={leadId} holder={`${c.first_name} ${c.last_name}`.trim()} run={run} onError={onError}  record={c} layout={leadLayout} reload={() => run(async () => undefined)}/>;
    case 'debts': return <DebtsBoard leadId={leadId} debts={file.debts} run={run} dv={c.file_type === 'debt_validation'} clientNo={c.client_no} />;
    case 'loans': return <StudentLoansTab leadId={leadId} debts={file.debts} run={run} clientNo={c.client_no} />;
    case 'lenders': return <Grouped title="Lenders and creditors on this file." rows={file.debts.filter((d: any) => !['withdrawn'].includes(d.status))} by={(d) => d.creditor_name} />;
    case 'servicing': return <Grouped title="Student-loan servicers, plans and statuses." rows={file.debts.filter((d: any) => d.kind.startsWith('student_loan'))} by={(d) => d.servicer || 'Servicer not recorded'} servicing />;
    case 'validation': return <Validation debts={file.debts} run={run} />;
    case 'budget': return <BudgetAnalysis leadId={leadId} file={file} run={run} />;
    case 'program': return <EnrollmentPlan leadId={leadId} file={file} run={run} />;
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
function BankAccounts({ leadId, holder, run, onError, record, layout, reload }: { leadId: string; holder: string; run: Run; onError: (e: unknown) => void; record: any; layout: any; reload: () => void }) {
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
      <Field label="Account number" hint={f.editing ? `Leave blank to keep ••••${f.last4}` : undefined}><input inputMode="numeric" maxLength={17} autoComplete="off" value={f.account} onChange={(e) => setF({ ...f, account: e.target.value.replace(/\D/g, '') })} /></Field>
      {!f.editing && <label className="check"><input type="checkbox" checked={f.is_primary} onChange={(e) => setF({ ...f, is_primary: e.target.checked })} /> Primary account for deposits</label>}
    </div><div className="row"><button className="btn btn-gold" disabled={f.holder_name.trim().length < 2 || f.bank_name.trim().length < 2 || !ROUTING_OK(f.routing) || (f.editing ? f.account.length > 0 && f.account.length < 4 : f.account.length < 4)} onClick={() => act(async () => {
      if (f.editing) await api(`/crm/bank-accounts/${f.editing}`, { method: 'PUT', body: { holder_name: f.holder_name.trim(), bank_name: f.bank_name.trim(), account_type: f.account_type, routing_number: f.routing, ...(f.account ? { account_number: f.account } : {}) } });
      else await api(`/crm/clients/${leadId}/bank-accounts`, { body: { holder_name: f.holder_name.trim(), bank_name: f.bank_name.trim(), account_type: f.account_type, routing_number: f.routing, account_number: f.account, is_primary: f.is_primary } });
      setF(null);
    }, f.editing ? 'Bank account updated' : 'Bank account added')}>{f.editing ? 'Save changes' : 'Save account'}</button><button className="btn btn-ghost" onClick={() => setF(null)}>Cancel</button></div></div>}
    {list.data?.length === 0 ? <Empty>No bank accounts on file.</Empty> : <table className="table"><thead><tr><th>Bank</th><th>Holder</th><th>Type</th><th>Routing</th><th>Account</th><th /></tr></thead>
      <tbody>{list.data?.map((a: any) => <tr key={a.id}><td><b>{a.bank_name}</b>{a.is_primary && <> <Badge tone="gold">primary</Badge></>}</td><td>{a.holder_name}</td><td>{a.account_type}</td><td className="nowrap">{a.routing_number}</td>
        <td className="nowrap"><code>{shown[a.id] ?? `••••${a.account_last4}`}</code>{!shown[a.id] && can('crm.pii') && <button className="btn sm btn-ghost" onClick={() => reveal(a.id)}>Reveal</button>}</td>
        <td>{can('crm.write') && <span className="row">{!a.is_primary && <button className="btn sm btn-ghost" onClick={() => act(() => api(`/crm/bank-accounts/${a.id}/primary`, { body: {} }), 'Primary account changed')}>Make primary</button>}
          <button className="btn sm" onClick={() => setF({ editing: a.id, last4: a.account_last4, holder_name: a.holder_name, bank_name: a.bank_name, account_type: a.account_type, routing: a.routing_number, account: '', is_primary: a.is_primary })}>Edit</button>
          <button className="btn sm btn-ghost" onClick={() => { if (window.confirm(`Remove ${a.bank_name} ••••${a.account_last4}?${a.is_primary && list.data.length > 1 ? ' The most recently added remaining account becomes primary.' : ''}`)) act(() => api(`/crm/bank-accounts/${a.id}`, { method: 'DELETE' }), 'Bank account removed'); }}>Remove</button></span>}</td></tr>)}</tbody></table>}
    {(can('designer.publish') || layout?.sections.some((x: any) => x.id === 'bank_accounts' && x.fields.length)) && <CustomTab view="x-bank-accounts" label="Bank Accounts" layout={layout} record={record} canEdit={can('crm.write')} canDesign={can('designer.publish')}
      save={(custom) => api(`/crm/leads/${leadId}`, { method: 'PATCH', body: { custom } }).then(() => reload())} onChanged={reload} />}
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

/** E-sign documents on the client's Docs tab (like ClixSign Docs): status, who sent it, signers and signers left, date;
 *  view the signed PDF, download it, and view the document log (every event, hash-chained). */
const ESIGN_STATUS: Record<string, [string, any]> = { draft: ['Draft', 'muted'], sent: ['Sent', 'gold'], viewed: ['Document Opened', 'blue'], partially_signed: ['Client signed — awaiting agent signature', 'warn'],
  completed: ['Completed', 'ok'], declined: ['Declined', 'bad'], voided: ['Voided', 'bad'], expired: ['Expired', 'muted'] };
/**
 * Document log with live signing progress: where the client is (opened → consented → signature adopted → fields placed →
 * finished → completed), every signature field of the service agreement (who signs it, signature or initials, page) with
 * its state, and what to tell the client next. Updates live while open (event stream + a 4-second check).
 */
function EsignLog({ id, first, onClose, onError }: { id: string; first: any; onClose: () => void; onError: (e: unknown) => void }) {
  const [log, setLog] = useState<any>(first);
  const done = ['completed', 'voided', 'declined', 'expired'].includes(log.packet.status);
  useEffect(() => {
    let live = true;
    const load = () => api(`/agreements/packets/${id}`).then((x) => { if (live) setLog((prev: any) => (JSON.stringify(prev) === JSON.stringify(x) ? prev : x)); }).catch((e) => { if (live) onError(e); });
    liveSync.addEventListener('change', load);
    const t = done ? null : setInterval(load, 4000);
    return () => { live = false; liveSync.removeEventListener('change', load); if (t) clearInterval(t); };
  }, [id, done]);
  const client = log.signers.find((s: any) => s.role === 'client'); const agent = log.signers.find((s: any) => s.role === 'company');
  const pts: any[] = log.definition?.signature_points ?? [];
  const signedIds = new Set(log.marks.map((m: any) => m.point_id));
  const markAt = (pid: string) => log.marks.find((m: any) => m.point_id === pid)?.signed_at;
  const placed = new Set<string>(client?.progress?.placed ?? []);
  const clientPts = pts.filter((p) => p.role === 'client'); const reqPts = clientPts.filter((p) => p.required);
  const clientDone = !!client?.signed_at;
  const reqDone = reqPts.filter((p) => signedIds.has(p.id) || (!clientDone && placed.has(p.id))).length;
  const pct = log.packet.status === 'completed' ? 100 : reqPts.length ? Math.round((reqDone / reqPts.length) * (clientDone ? 100 : 90)) : 0;
  const steps: [string, string | null | undefined, string?][] = [
    ['Sent', log.packet.sent_at], ['Opened', client?.viewed_at], ['Agreed to e-sign', client?.consented_at],
    ['Signature adopted', client?.signed_at ?? client?.progress?.adopted_at], [`Fields ${clientDone ? reqPts.length : reqDone}/${reqPts.length}`, clientDone || (reqPts.length > 0 && reqDone === reqPts.length) ? (client?.signed_at ?? client?.progress_at) : null],
    ['Finished', client?.signed_at], ['Completed', log.packet.completed_at],
  ];
  const cur = steps.findIndex(([, at]) => !at);
  const remaining = reqPts.filter((p) => !placed.has(p.id) && !signedIds.has(p.id));
  const next = log.packet.status === 'completed' ? 'Completed — the client signed every field and your signature was applied. The signed copy was emailed to the client; Review or Download it from the Docs tab.'
    : log.packet.status === 'declined' ? 'The client declined to sign. Ask why, then prepare a new agreement if needed.'
    : log.packet.status === 'voided' || log.packet.status === 'expired' ? `This agreement is ${log.packet.status}. Send a new one.`
    : clientDone ? (agent && !agent.signed_at ? `The client signed. Waiting for ${agent.name}'s signature (adopt it in My Account → My signature to apply it automatically).` : 'The client signed. Completing…')
    : !client?.viewed_at ? 'The client has not opened the email yet. Ask them to look for “Your Electronic Signature Is Requested” from Student Loans Solutions (check spam) and press REVIEW & SIGN NOW.'
    : !client?.consented_at ? 'The client opened the agreement. Next: tick both boxes on the Welcome page and press Begin Signing.'
    : !client?.progress?.adopted ? 'Next: in the Signature Manager the client types or draws their signature and initials, then presses Adopt & Confirm Signature.'
    : remaining.length ? `Next: ${remaining.length} field${remaining.length === 1 ? '' : 's'} left — ${remaining.slice(0, 3).map((p) => `${p.kind === 'initials' ? 'initials' : 'signature'} on page ${p.signature_at.page}`).join(', ')}${remaining.length > 3 ? '…' : ''}. Tell them to press Next Field and click each highlighted “Sign Here”.`
    : 'Every field is placed. Next: the client presses Finish Document (bottom bar) to sign.';
  const fieldState = (p: any) => {
    if (signedIds.has(p.id)) return <span className="ok-text">✓ Signed {when(markAt(p.id))}{p.role === 'company' && agent?.evidence?.auto_applied ? ' (applied automatically)' : ''}</span>;
    if (p.role === 'client' && placed.has(p.id)) return <span className="warn-text">● Placed — not finished yet</span>;
    if (p.role === 'company') return <span className="muted">{log.packet.status === 'completed' ? '—' : 'Applied automatically when the client finishes'}</span>;
    if (clientDone) return <span className="muted">— Not signed{p.required ? '' : ' (optional)'}</span>;
    return <span className="muted">○ Waiting{p.required ? '' : ' (optional)'}</span>;
  };
  return <div className="pdf-modal" role="dialog" aria-modal="true" aria-label="Document log">
    <div className="row between"><b>Document log — {log.packet.title}</b><span className="row"><span className="live-dot" title="Updates live" aria-label="Live">● Live</span><button className="btn" onClick={onClose}>Close</button></span></div>
    <div className="esign-progress">
      <Ring3D pct={pct} label={label(log.packet.status)} tone={log.packet.status === 'completed' ? 'ok' : ['declined', 'voided', 'expired'].includes(log.packet.status) ? 'bad' : 'gold'} />
      <ol className="esign-steps3d">{steps.map(([t, at], i) => <li key={t} className={at ? 'done' : i === cur ? 'now' : ''}><span className="esign-step-cube">{at ? '✓' : i + 1}</span><b>{t}</b><small>{at ? when(at) : i === cur ? 'in progress' : ''}</small></li>)}</ol>
    </div>
    <p className="esign-next" role="status">{next}</p>
    <h4>Signature fields in the service agreement</h4>
    <div style={{ overflow: 'auto' }}><table className="table compact"><thead><tr><th>Who signs</th><th>Field</th><th>Type</th><th className="num">Page</th><th>Status</th></tr></thead>
      <tbody>{pts.map((p) => <tr key={p.id} className={signedIds.has(p.id) ? 'row-ok' : p.role === 'client' && placed.has(p.id) ? 'row-warn' : ''}>
        <td>{p.role === 'company' ? (agent?.name ?? 'Agent') : (client?.name ?? 'Client')}</td><td>{p.title}{p.required ? '' : <small className="muted"> (optional)</small>}</td>
        <td>{p.kind === 'initials' ? 'Initials' : 'Signature'}</td><td className="num">{p.signature_at?.page}</td><td>{fieldState(p)}</td></tr>)}</tbody></table></div>
    <h4>Event log</h4>
    <p className="small">{log.chain?.ok ? '✓ The event chain verifies: no event was changed or removed.' : '⚠ The event chain does not verify.'}</p>
    <div style={{ overflow: 'auto' }}><table className="table compact"><thead><tr><th>When</th><th>Event</th><th>By</th></tr></thead>
      <tbody>{[...log.events].reverse().map((e: any) => <tr key={e.seq}><td className="nowrap">{when(e.created_at)}</td><td>{label(e.event_type.replace(/\./g, '_'))}{e.detail?.point ? <small className="muted"> — {pts.find((p) => p.id === e.detail.point)?.title ?? e.detail.point}</small> : null}</td><td><small>{e.actor.startsWith('signer:') ? 'Client' : e.actor.startsWith('user:') ? (log.signers.find((s: any) => `user:${s.user_id}` === e.actor)?.name ?? 'Staff') : e.actor.replace('system:', 'System ')}</small></td></tr>)}</tbody></table></div>
  </div>;
}

function EsignDocs({ rows, onError }: { rows: any[]; onError: (e: unknown) => void }) {
  const [log, setLog] = useState<any>(null); const [menu, setMenu] = useState<string | null>(null);
  const [review, setReview] = useState<{ title: string; id: string } | null>(null);
  // Live updates come through the event stream; while an agreement is out for signature, also re-check every 20 s
  // (quietly — the screen only changes when the status did), so "Completed" always shows up without a reload.
  const waiting = rows.some((a) => ['sent', 'viewed', 'partially_signed'].includes(a.status));
  useEffect(() => { if (!waiting) return; const t = setInterval(() => liveSync.dispatchEvent(new Event('change')), 20_000); return () => clearInterval(t); }, [waiting]);
  const tenantHdr = tenantHeaders;
  const openLog = async (id: string) => { setMenu(null); try { setLog(await api(`/agreements/packets/${id}`)); } catch (e) { onError(e); } };
  const reviewPdf = (a: any) => { setMenu(null); setReview({ title: a.title, id: a.id }); };
  const viewPdf = async (a: any) => {
    setMenu(null);
    const w = window.open('', '_blank');   // opened in the click, so pop-up blockers allow it
    try {
      const r = await fetch(`/api/agreements/packets/${a.id}/signed.pdf?inline=1`, { headers: tenantHdr() });
      if (!r.ok) throw new Error(r.status === 403 ? 'You do not have permission to open signed documents' : `Could not open the signed document (HTTP ${r.status})`);
      const u = URL.createObjectURL(await r.blob()); if (w) w.location.href = u; else window.open(u, '_blank');
    } catch (e) { w?.close(); onError(e); }
  };
  const save = (a: { id: string; title: string }) => { setMenu(null); download(`/agreements/packets/${a.id}/signed.pdf`, `${a.title} — signed.pdf`).catch(onError); };
  return <>
    <table className="table"><thead><tr><th>Document title</th><th>Status</th><th>Sent by</th><th className="num"># Signers</th><th className="num"># Signers left</th><th>Date</th><th /></tr></thead>
      <tbody>{rows.map((a) => { const st = a.status === 'sent' && a.opened ? ESIGN_STATUS.viewed : ESIGN_STATUS[a.status] ?? [label(a.status), 'muted'];
        const pct = a.status === 'completed' ? 100 : a.signers ? ((a.signers - a.signers_left) / a.signers) * 100 : 0;
        return <tr key={a.id}><td><span className="row nowrap-row"><Ring3D size={38} pct={pct} tone={a.status === 'completed' ? 'ok' : ['declined', 'voided', 'expired'].includes(a.status) ? 'bad' : 'gold'} title={`${a.signers - a.signers_left} of ${a.signers} signed`} /><span>{a.title}</span></span></td><td><Badge tone={st[1]}>{st[0]}</Badge></td><td>{a.sent_by ?? '—'}</td><td className="num">{a.signers}</td><td className="num">{a.signers_left}</td><td className="nowrap">{when(a.completed_at ?? a.sent_at ?? a.created_at)}</td>
          <td className="esign-menu nowrap">
            {a.has_signed && <><button className="btn sm" onClick={() => reviewPdf(a)}>Review</button>{' '}<button className="btn sm" onClick={() => save(a)} aria-label={`Download ${a.title}`}>⭳ Download</button>{' '}</>}
            <button className="btn sm btn-ghost" aria-label={`Actions for ${a.title}`} aria-expanded={menu === a.id} onClick={() => setMenu(menu === a.id ? null : a.id)}>•••</button>
            {menu === a.id && <div className="esign-menu-list" role="menu">
              {a.has_signed && <button role="menuitem" onClick={() => reviewPdf(a)}>Review here</button>}
              {a.has_signed && <button role="menuitem" onClick={() => viewPdf(a)}>View in new tab</button>}
              {a.has_signed && <button role="menuitem" onClick={() => save(a)}>Download</button>}
              <button role="menuitem" onClick={() => openLog(a.id)}>View document log</button></div>}</td></tr>; })}</tbody></table>
    {review && <div className="pdf-modal" role="dialog" aria-modal="true" aria-label={`Signed document — ${review.title}`}>
      <div className="row between"><b>{review.title} — signed</b><span className="row"><button className="btn btn-gold" onClick={() => save(review)}>⭳ Download to my computer</button><button className="btn" onClick={() => setReview(null)}>Close</button></span></div>
      <div className="esign-review"><Suspense fallback={<p className="muted">Loading the signed document…</p>}><PdfPages url={`/api/agreements/packets/${review.id}/signed.pdf?inline=1`} headers={tenantHdr()} label="Signed agreement" /></Suspense></div></div>}
    {log && <EsignLog id={log.packet.id} first={log} onClose={() => setLog(null)} onError={onError} />}
  </>;
}
