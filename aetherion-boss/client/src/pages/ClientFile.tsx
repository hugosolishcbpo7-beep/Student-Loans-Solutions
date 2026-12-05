/**
 * Client File — the full client dashboard for debt-relief and student-loan files.
 * Profile card on the left (assignments, identity, address, live budget totals); tabs on the right for history,
 * debts & creditors, budget, program & deposits, settlements, tasks and applications. Every figure is live.
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { api, money, when } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, Panel, Stat, statusTone, useLoad } from '../components/ui';
import { caseTone } from './Cases';

const FILE_TYPES: [string, string][] = [['general', 'General'], ['student_loan', 'Student Loan'], ['debt_settlement', 'Debt Settlement'], ['mca_financing', 'MCA Financing'],
  ['mca_debt_resolution', 'MCA Debt Resolution'], ['auto_refinance', 'Auto Refinance'], ['medical_bills', 'Medical Bills'], ['personal_loan', 'Personal Loan'], ['debt_validation', 'Debt Validation']];
const DEBT_KINDS: [string, string][] = [['credit_card', 'Credit card'], ['medical', 'Medical'], ['personal_loan', 'Personal loan'], ['student_loan_federal', 'Student loan — federal'],
  ['student_loan_private', 'Student loan — private'], ['auto', 'Auto'], ['collection', 'Collection'], ['mca', 'MCA'], ['other', 'Other']];
const LOAN_PROGRAMS = ['direct_subsidized', 'direct_unsubsidized', 'direct_plus', 'direct_consolidation', 'ffel', 'perkins', 'private'];
const LOAN_STATUSES = ['in_school', 'grace', 'in_repayment', 'deferment', 'forbearance', 'delinquent', 'default'];
const INCOME = ['wages', 'self_employment', 'benefits', 'support', 'other_income'];
const EXPENSE = ['housing', 'utilities', 'food', 'transportation', 'insurance', 'medical', 'childcare', 'education', 'debt_payments', 'other_expense'];
const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'converted', 'lost'];
const label = (s: string) => s.replace(/_/g, ' ');
const toMinor = (s: string) => { const n = Number(String(s).replace(/[$,\s]/g, '')); return String(s).trim() !== '' && Number.isFinite(n) ? Math.round(n * 100) : NaN; };
const d10 = (v: any) => (v ? String(v).slice(0, 10) : '');
const debtTone = (s: string): any => ({ settled: 'ok', paid_off: 'ok', in_negotiation: 'cyan', enrolled: 'gold', pending_review: 'muted', excluded: 'muted', withdrawn: 'muted' }[s] ?? 'muted');
type Run = (fn: () => Promise<unknown>, ok?: string) => Promise<void>;
type TabKey = 'history' | 'debts' | 'budget' | 'program' | 'settlements' | 'tasks' | 'applications';

export default function ClientFile() {
  const { id = '' } = useParams(); const nav = useNavigate(); const { can } = useApp();
  const f = useLoad(() => api(`/crm/clients/${id}/file`), [id]);
  const [tab, setTab] = useState<TabKey>('history');
  const [err, setErr] = useState<unknown>(null); const [msg, setMsg] = useState('');
  const run: Run = async (fn, ok) => { setErr(null); setMsg(''); try { await fn(); if (ok) setMsg(ok); f.reload(); } catch (e) { setErr(e); } };
  if (f.error) return <div><ErrorNote error={f.error} /><Link to="/crm">← Back to CRM</Link></div>;
  if (!f.data) return <p className="muted">Loading client file…</p>;
  const { client: c, totals, budget, alerts } = f.data;
  const tabs: [TabKey, string, number?][] = [['history', 'History', f.data.history.length], ['debts', 'Debts & Creditors', totals.debts], ['budget', 'Budget'],
    ['program', 'Program & Deposits'], ['settlements', 'Settlements', f.data.offers.filter((o: any) => o.status === 'proposed').length], ['tasks', 'Tasks', f.data.tasks.length], ['applications', 'Applications', f.data.cases.length]];
  return (
    <div className="client-file">
      <nav className="crumbs" aria-label="Breadcrumb"><Link to="/crm">CRM</Link> / <Link to="/crm">Contacts</Link> / <span>{c.first_name} {c.last_name}</span></nav>
      <header className="cf-head">
        <div>
          <h1>{c.first_name} {c.last_name} <button className={`star ${f.data.favorite ? 'on' : ''}`} aria-pressed={f.data.favorite} aria-label={f.data.favorite ? 'Remove from favourites' : 'Add to favourites'}
            onClick={() => run(() => api(`/crm/clients/${id}/favorite`, { method: 'PUT', body: { favorite: !f.data.favorite } }))}>★</button></h1>
          <div className="row wrap"><Badge tone="gold">{c.client_no}</Badge><Badge tone="cyan">{label(c.file_type)}</Badge><Badge tone={statusTone(c.status)}>{c.status}</Badge>
            {c.business_name && <span className="muted small">{c.business_name}</span>}{c.archived_at && <Badge tone="warn">archived</Badge>}</div>
        </div>
        <div className="row wrap">
          {can('crm.write') && <select aria-label="Update status" value={c.status} onChange={(e) => run(() => api(`/crm/leads/${id}`, { method: 'PATCH', body: { status: e.target.value } }), 'Status updated')}>{LEAD_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</select>}
          {can('cases.write') && <button className="btn" onClick={() => nav(`/crm?lead=${id}`)}>+ New case</button>}
          {can('crm.write') && <AddAlert leadId={id} onDone={() => run(async () => undefined, 'Alert added')} onError={setErr} />}
        </div>
      </header>
      {msg && <p className="ok-text" role="status">{msg}</p>}<ErrorNote error={err} />
      {alerts.length > 0 && <div className="cf-alerts" role="region" aria-label="Client alerts">{alerts.map((a: any) => <div key={a.id} className={`cf-alert sev-${a.severity}`}>
        <Badge tone={a.severity === 'critical' ? 'bad' : a.severity === 'warning' ? 'warn' : 'blue'}>{a.severity}</Badge><span className="cf-alert-text">{a.body}</span>{a.due_at && <time>{when(a.due_at)}</time>}
        {can('crm.write') && <button className="btn sm btn-ghost" onClick={() => run(() => api(`/crm/alerts/${a.id}/dismiss`, { body: {} }))}>Dismiss</button>}</div>)}</div>}
      <div className="stat-grid wide cf-stats">
        <Stat label="Total debt" value={money(totals.total_balance_minor)} hint={`${totals.debts} account(s)`} />
        <Stat label="Enrolled" value={money(totals.enrolled_balance_minor)} hint={f.data.enrollment ? label(f.data.enrollment.status) : 'not enrolled'} />
        <Stat label="Saved" value={money(f.data.savings?.cleared_minor ?? 0)} hint={f.data.savings ? `${money(f.data.savings.committed_minor)} committed` : '—'} />
        <Stat label="Settled" value={totals.settled} hint={f.data.savings ? `${money(f.data.savings.fees_earned_minor)} fees earned` : ''} />
        <Stat label="Monthly net" value={money(budget.net_minor)} tone={budget.net_minor < 0 ? 'bad' : undefined} hint={`${money(budget.income_minor)} in · ${money(budget.expenses_minor)} out`} />
      </div>
      <div className="cf-grid">
        <ProfileCard file={f.data} onSaved={() => run(async () => undefined, 'Profile saved')} onError={setErr} />
        <section className="cf-main">
          <div className="tabs" role="tablist" aria-label="Client file sections">{tabs.map(([k, t, n]) => <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{t}{n ? <span className="count">{n}</span> : null}</button>)}</div>
          {tab === 'history' && <History leadId={id} items={f.data.history} onChange={f.reload} onError={setErr} />}
          {tab === 'debts' && <Debts leadId={id} debts={f.data.debts} run={run} />}
          {tab === 'budget' && <Budget leadId={id} budget={budget} run={run} />}
          {tab === 'program' && <Program leadId={id} file={f.data} run={run} />}
          {tab === 'settlements' && <Settlements file={f.data} run={run} />}
          {tab === 'tasks' && <Panel>{f.data.tasks.length === 0 ? <Empty>No tasks for this client.</Empty> : <table className="table"><thead><tr><th>Task</th><th>Due</th><th>Status</th></tr></thead>
            <tbody>{f.data.tasks.map((t: any) => <tr key={t.id}><td>{t.title}</td><td>{when(t.due_at)}</td><td><Badge tone={statusTone(t.status)}>{t.status}</Badge></td></tr>)}</tbody></table>}</Panel>}
          {tab === 'applications' && <Panel>{f.data.cases.length === 0 ? <Empty>No applications. Start one with “+ New case”.</Empty> : <table className="table"><thead><tr><th>Number</th><th>Type</th><th>Status</th><th>Updated</th></tr></thead>
            <tbody>{f.data.cases.map((x: any) => <tr key={x.id} className="clickable" onClick={() => nav(`/cases?case=${x.id}`)}><td>{x.case_number}</td><td>{x.type_name}</td><td><Badge tone={caseTone(x.status)}>{label(x.status)}</Badge></td><td>{when(x.updated_at)}</td></tr>)}</tbody></table>}</Panel>}
        </section>
      </div>
    </div>
  );
}

function ProfileCard({ file, onSaved, onError }: { file: any; onSaved: () => void; onError: (e: unknown) => void }) {
  const { can } = useApp(); const c = file.client;
  const people = useLoad(() => api('/crm/assignees').catch(() => []));
  const init = () => ({ first_name: c.first_name ?? '', last_name: c.last_name ?? '', email: c.email ?? '', phone: c.phone ?? '', file_type: c.file_type, owner_user_id: c.owner_user_id ?? '',
    secondary_owner_user_id: c.secondary_owner_user_id ?? '', dob: d10(c.dob), ssn: '', address_line1: c.address_line1 ?? '', address_line2: c.address_line2 ?? '', city: c.city ?? '', state: c.state ?? '', postal_code: c.postal_code ?? '' });
  const [p, setP] = useState(init); const [revealed, setRevealed] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { setP(init()); setRevealed(null); }, [c.updated_at]);
  const ro = !can('crm.write');
  const set = (k: string) => (e: any) => setP({ ...p, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try {
      const nul = (v: string) => (v.trim() === '' ? null : v.trim());
      const body: any = { first_name: p.first_name.trim(), last_name: p.last_name.trim(), email: nul(p.email), phone: nul(p.phone), file_type: p.file_type, secondary_owner_user_id: p.secondary_owner_user_id || null,
        dob: nul(p.dob), address_line1: nul(p.address_line1), address_line2: nul(p.address_line2), city: nul(p.city), state: nul(p.state), postal_code: nul(p.postal_code) };
      if (p.ssn.trim()) body.ssn = p.ssn.trim();
      await api(`/crm/clients/${c.id}/profile`, { method: 'PATCH', body });
      if ((p.owner_user_id || null) !== (c.owner_user_id ?? null)) await api(`/crm/leads/${c.id}`, { method: 'PATCH', body: { owner_user_id: p.owner_user_id || null } });
      onSaved();
    } catch (e) { onError(e); } finally { setBusy(false); }
  };
  const reveal = async () => {
    const reason = window.prompt('Reason for viewing the full SSN (recorded in the audit log):');
    if (!reason) return;
    try { setRevealed((await api(`/crm/clients/${c.id}/ssn/reveal`, { body: { reason } })).ssn); } catch (e) { onError(e); }
  };
  return (
    <aside className="cf-profile panel" aria-label="Client profile">
      <Field label="File type"><select aria-label="File type" disabled={ro} value={p.file_type} onChange={set('file_type')}>{FILE_TYPES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
      <Field label="Assignment"><select aria-label="Assignment" disabled={ro} value={p.owner_user_id} onChange={set('owner_user_id')}><option value="">— none —</option>{(people.data ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select></Field>
      <Field label="Secondary assignment"><select aria-label="Secondary assignment" disabled={ro} value={p.secondary_owner_user_id} onChange={set('secondary_owner_user_id')}><option value="">— none —</option>{(people.data ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select></Field>
      <div className="kv"><span>Customer ID</span><b>{c.client_no}</b></div>
      <div className="form-grid two">
        <Field label="First name"><input disabled={ro} value={p.first_name} onChange={set('first_name')} /></Field>
        <Field label="Last name"><input disabled={ro} value={p.last_name} onChange={set('last_name')} /></Field>
      </div>
      <Field label="Phone"><input disabled={ro} type="tel" value={p.phone} onChange={set('phone')} /></Field>
      <Field label="Email"><input disabled={ro} type="email" value={p.email} onChange={set('email')} /></Field>
      <Field label="Date of birth"><input disabled={ro} type="date" value={p.dob} onChange={set('dob')} /></Field>
      <Field label="SSN" hint="Stored encrypted. Only the last 4 digits are shown.">
        <div className="row"><code className="ssn">{revealed ?? c.ssn_masked ?? 'not on file'}</code>
          {c.ssn_masked && can('crm.pii') && !revealed && <button className="btn sm btn-ghost" onClick={reveal}>Reveal</button>}</div>
        {!ro && <input aria-label="Replace SSN" inputMode="numeric" autoComplete="off" placeholder={c.ssn_masked ? 'Replace SSN (9 digits)' : 'Add SSN (9 digits)'} value={p.ssn} onChange={set('ssn')} />}
      </Field>
      <Field label="Address"><input disabled={ro} aria-label="Street" placeholder="Street" value={p.address_line1} onChange={set('address_line1')} /><input disabled={ro} aria-label="Apt or suite" placeholder="Apt / suite" value={p.address_line2} onChange={set('address_line2')} /></Field>
      <div className="form-grid three">
        <Field label="City"><input disabled={ro} value={p.city} onChange={set('city')} /></Field>
        <Field label="State"><input disabled={ro} maxLength={2} value={p.state} onChange={set('state')} /></Field>
        <Field label="ZIP"><input disabled={ro} inputMode="numeric" value={p.postal_code} onChange={set('postal_code')} /></Field>
      </div>
      <div className="cf-money">
        <div><span>Income</span><b>{money(file.budget.income_minor)}</b></div>
        <div><span>Expenses</span><b>{money(file.budget.expenses_minor)}</b></div>
        <div><span>Net</span><b className={file.budget.net_minor < 0 ? 'bad-text' : 'ok-text'}>{money(file.budget.net_minor)}</b></div>
      </div>
      {!ro && <button className="btn btn-gold wide" disabled={busy || !p.first_name.trim()} onClick={save}>{busy ? 'Saving…' : 'Save profile'}</button>}
      <p className="muted small">Created {when(c.created_at)} · Updated {when(c.updated_at)}</p>
    </aside>
  );
}

function AddAlert({ leadId, onDone, onError }: { leadId: string; onDone: () => void; onError: (e: unknown) => void }) {
  const [open, setOpen] = useState(false); const [body, setBody] = useState(''); const [severity, setSeverity] = useState('info');
  if (!open) return <button className="btn" onClick={() => setOpen(true)}>Add alert</button>;
  return <span className="row"><input aria-label="Alert text" placeholder="Alert for anyone opening this file" value={body} onChange={(e) => setBody(e.target.value)} />
    <select aria-label="Alert severity" value={severity} onChange={(e) => setSeverity(e.target.value)}><option value="info">info</option><option value="warning">warning</option><option value="critical">critical</option></select>
    <button className="btn sm btn-gold" disabled={!body.trim()} onClick={async () => { try { await api(`/crm/clients/${leadId}/alerts`, { body: { body: body.trim(), severity } }); setOpen(false); setBody(''); onDone(); } catch (e) { onError(e); } }}>Save</button>
    <button className="btn sm btn-ghost" onClick={() => setOpen(false)}>Cancel</button></span>;
}

const HISTORY_FILTERS: [string, string[]][] = [['All', []], ['Calls', ['call']], ['Emails', ['email']], ['SMS', ['sms']], ['Notes', ['note', 'meeting']], ['Debts', ['debt']], ['Budget', ['budget']],
  ['Program', ['enrollment']], ['Settlements', ['settlement']], ['Alerts', ['alert']], ['Profile', ['profile', 'status_change', 'system']]];
function History({ leadId, items, onChange, onError }: { leadId: string; items: any[]; onChange: () => void; onError: (e: unknown) => void }) {
  const { can } = useApp(); const [filter, setFilter] = useState('All'); const [q, setQ] = useState(''); const [kind, setKind] = useState('note'); const [body, setBody] = useState('');
  const shown = useMemo(() => {
    const kinds = HISTORY_FILTERS.find(([k]) => k === filter)![1];
    return items.filter((h) => (!kinds.length || kinds.includes(h.kind)) && (!q || h.body.toLowerCase().includes(q.toLowerCase())));
  }, [items, filter, q]);
  const log = async () => { try { await api(`/crm/leads/${leadId}/activities`, { body: { kind, body: body.trim() } }); setBody(''); onChange(); } catch (e) { onError(e); } };
  return <Panel>
    {can('crm.write') && <div className="row wrap cf-log"><select aria-label="Activity type" value={kind} onChange={(e) => setKind(e.target.value)}>{['note', 'call', 'email', 'sms', 'meeting'].map((k) => <option key={k} value={k}>{k === 'sms' ? 'SMS' : k}</option>)}</select>
      <input aria-label="Activity details" placeholder={kind === 'call' ? 'Call summary — outcome, next step' : 'Add a note…'} value={body} onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && body.trim()) log(); }} />
      <button className="btn" disabled={!body.trim()} onClick={log}>Log</button></div>}
    <div className="row wrap chips" role="group" aria-label="Filter history">{HISTORY_FILTERS.map(([k]) => <button key={k} className={`chip ${filter === k ? 'on' : ''}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>{k}</button>)}
      <input aria-label="Search this client's history" placeholder="Search this contact's records…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
    {shown.length === 0 ? <Empty>Nothing here yet.</Empty> : <ul className="timeline">{shown.map((h) => <li key={h.id}><Badge tone={h.actor_type === 'customer' ? 'cyan' : 'muted'}>{h.kind}</Badge> {h.body}
      <time>{when(h.created_at)}{h.actor_type === 'customer' ? ' · client (portal)' : h.actor_name ? ` · ${h.actor_name}` : ''}</time></li>)}</ul>}
  </Panel>;
}

function Debts({ leadId, debts, run }: { leadId: string; debts: any[]; run: Run }) {
  const { can } = useApp();
  const blank = { kind: 'credit_card', creditor_name: '', collector_name: '', account_last4: '', current_balance: '', original_balance: '', apr: '', monthly_payment: '', servicer: '', loan_program: '', repayment_plan: '', loan_status: '' };
  const [d, setD] = useState<any>(null);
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
  return <Panel actions={can('crm.write') && !d && <button className="btn btn-gold" onClick={() => setD(blank)}>Add debt</button>}>
    {d && <div className="note"><div className="form-grid">
      <Field label="Type"><select aria-label="Debt type" value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value, loan_program: '' })}>{DEBT_KINDS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
      <Field label="Creditor *"><input value={d.creditor_name} onChange={(e) => setD({ ...d, creditor_name: e.target.value })} /></Field>
      <Field label="Collector / agency"><input value={d.collector_name} onChange={(e) => setD({ ...d, collector_name: e.target.value })} /></Field>
      <Field label="Account — last 4 only" hint="Full account numbers are never stored."><input inputMode="numeric" maxLength={4} value={d.account_last4} onChange={(e) => setD({ ...d, account_last4: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="Current balance *"><input inputMode="decimal" placeholder="0.00" value={d.current_balance} onChange={(e) => setD({ ...d, current_balance: e.target.value })} /></Field>
      <Field label="Original balance"><input inputMode="decimal" value={d.original_balance} onChange={(e) => setD({ ...d, original_balance: e.target.value })} /></Field>
      <Field label="APR %"><input inputMode="decimal" value={d.apr} onChange={(e) => setD({ ...d, apr: e.target.value })} /></Field>
      <Field label="Monthly payment"><input inputMode="decimal" value={d.monthly_payment} onChange={(e) => setD({ ...d, monthly_payment: e.target.value })} /></Field>
      {student && <>
        <Field label="Servicer"><input value={d.servicer} onChange={(e) => setD({ ...d, servicer: e.target.value })} /></Field>
        <Field label="Loan program"><select aria-label="Loan program" value={d.loan_program} onChange={(e) => setD({ ...d, loan_program: e.target.value })}><option value="">—</option>{LOAN_PROGRAMS.filter((x) => (d.kind === 'student_loan_private' ? x === 'private' : x !== 'private')).map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
        <Field label="Repayment plan"><select aria-label="Repayment plan" value={d.repayment_plan} onChange={(e) => setD({ ...d, repayment_plan: e.target.value })}><option value="">—</option>{['standard', 'graduated', 'extended', 'income_driven', 'other'].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
        <Field label="Loan status"><select aria-label="Loan status" value={d.loan_status} onChange={(e) => setD({ ...d, loan_status: e.target.value })}><option value="">—</option>{LOAN_STATUSES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
      </>}
    </div>
      <div className="row"><button className="btn btn-gold" disabled={d.creditor_name.trim().length < 2 || !(toMinor(d.current_balance) >= 0)} onClick={add}>Save debt</button><button className="btn btn-ghost" onClick={() => setD(null)}>Cancel</button></div></div>}
    {debts.length === 0 ? <Empty>No debts recorded. Add each creditor to build the program.</Empty> :
      <table className="table"><thead><tr><th>Creditor</th><th>Type</th><th>Acct</th><th className="num">Balance</th><th className="num">APR</th><th>Detail</th><th>Status</th>{can('crm.write') && <th />}</tr></thead>
        <tbody>{debts.map((x) => <tr key={x.id}><td><b>{x.creditor_name}</b>{x.collector_name && <><br /><small className="muted">via {x.collector_name}</small></>}</td><td>{label(x.kind)}</td><td>{x.account_last4 ? `…${x.account_last4}` : '—'}</td>
          <td className="num">{money(x.current_balance_minor)}{x.enrolled_balance_minor != null && x.enrolled_balance_minor !== x.current_balance_minor && <><br /><small className="muted">enrolled {money(x.enrolled_balance_minor)}</small></>}</td>
          <td className="num">{x.apr_bp != null ? `${(x.apr_bp / 100).toFixed(2)}%` : '—'}</td>
          <td className="small">{x.kind.startsWith('student_loan') ? [x.servicer, x.loan_program && label(x.loan_program), x.repayment_plan && label(x.repayment_plan), x.loan_status && label(x.loan_status)].filter(Boolean).join(' · ') : x.delinquency_days ? `${x.delinquency_days} days late` : ''}</td>
          <td><Badge tone={debtTone(x.status)}>{label(x.status)}</Badge></td>
          {can('crm.write') && <td>{x.status === 'pending_review' && <button className="btn sm btn-ghost" onClick={() => run(() => api(`/crm/debts/${x.id}`, { method: 'PATCH', body: { status: 'excluded' } }), 'Debt excluded')}>Exclude</button>}
            {x.status === 'excluded' && <button className="btn sm btn-ghost" onClick={() => run(() => api(`/crm/debts/${x.id}`, { method: 'PATCH', body: { status: 'pending_review' } }))}>Include</button>}</td>}</tr>)}</tbody></table>}
  </Panel>;
}

function Budget({ leadId, budget, run }: { leadId: string; budget: any; run: Run }) {
  const { can } = useApp(); const [b, setB] = useState({ direction: 'income', category: 'wages', label: '', amount: '' });
  const cats = b.direction === 'income' ? INCOME : EXPENSE;
  const lines = (dir: string) => budget.items.filter((i: any) => i.direction === dir);
  return <Panel>
    <div className="stat-grid wide"><Stat label="Monthly income" value={money(budget.income_minor)} /><Stat label="Monthly expenses" value={money(budget.expenses_minor)} />
      <Stat label="Available for program" value={money(budget.net_minor)} tone={budget.net_minor < 0 ? 'bad' : undefined} hint="Enrollment deposits must fit inside this surplus" /></div>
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
  </Panel>;
}

function Program({ leadId, file, run }: { leadId: string; file: any; run: Run }) {
  const { can } = useApp(); const e = file.enrollment;
  const eligible = file.debts.filter((d: any) => d.status === 'pending_review');
  const [form, setForm] = useState<any>(null); const [reason, setReason] = useState('');
  const open = e && ['draft', 'active', 'paused'].includes(e.status);
  const start = () => setForm({ program: file.client.file_type === 'student_loan' ? 'student_loan' : file.client.file_type === 'mca_debt_resolution' ? 'mca_debt_resolution' : 'debt_settlement',
    term_months: '36', first_deposit_date: new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10), deposit: '', fee_pct: '25', debt_ids: eligible.map((d: any) => d.id), override: '' });
  const selected = form ? eligible.filter((d: any) => form.debt_ids.includes(d.id)) : [];
  const selTotal = selected.reduce((s: number, d: any) => s + d.current_balance_minor, 0);
  const dep = form ? toMinor(form.deposit) : 0;
  const fits = !!form && dep > 0 && file.budget.items.length > 0 && file.budget.net_minor >= dep;
  const act = (a: string, past: string, body: any = {}) => run(() => api(`/crm/enrollments/${e.id}/${a}`, { body }), `Enrollment ${past}`);
  return <Panel>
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
      {dep > 0 && <p className={fits ? 'ok-text' : 'bad-text'}>{file.budget.items.length === 0 ? 'No budget on file — complete the Budget tab, or give an override reason.' : fits ? `Fits the budget: ${money(dep)} of ${money(file.budget.net_minor)} monthly surplus.` : `Exceeds the monthly surplus of ${money(file.budget.net_minor)}.`}</p>}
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
  </Panel>;
}

function Settlements({ file, run }: { file: any; run: Run }) {
  const { can } = useApp();
  const negotiable = file.debts.filter((d: any) => ['enrolled', 'in_negotiation'].includes(d.status));
  const [o, setO] = useState<any>(null); const [accepting, setAccepting] = useState<string | null>(null); const [auth, setAuth] = useState({ method: 'recorded_call', ref: '' });
  return <Panel actions={can('crm.write') && negotiable.length > 0 && !o && <button className="btn btn-gold" onClick={() => setO({ debt_id: negotiable[0].id, amount: '', installments: '1', first: '', expires: '', notes: '' })}>Record offer</button>}>
    {file.enrollment?.status !== 'active' && <p className="muted small">Settlements can be accepted once the program enrollment is active.</p>}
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
          <td>{x.status === 'proposed' && can('crm.write') && (accepting === x.id
            ? <span className="row wrap"><select aria-label="Client authorization" value={auth.method} onChange={(e) => setAuth({ ...auth, method: e.target.value })}><option value="recorded_call">Recorded call</option><option value="signed_document">Signed document</option></select>
              <input aria-label="Authorization reference" placeholder="Call ID / document ref" value={auth.ref} onChange={(e) => setAuth({ ...auth, ref: e.target.value })} />
              <button className="btn sm btn-gold" disabled={auth.ref.trim().length < 3} onClick={() => run(async () => { await api(`/crm/offers/${x.id}/accept`, { body: { authorization_method: auth.method, authorization_reference: auth.ref.trim() } }); setAccepting(null); setAuth({ method: 'recorded_call', ref: '' }); }, 'Settlement accepted')}>Confirm</button>
              <button className="btn sm btn-ghost" onClick={() => setAccepting(null)}>Cancel</button></span>
            : <span className="row"><button className="btn sm" disabled={file.enrollment?.status !== 'active' || x.funding?.covered === false} title={x.funding?.covered === false ? 'Projected savings do not cover this offer' : file.enrollment?.status !== 'active' ? 'Activate the enrollment first' : undefined} onClick={() => setAccepting(x.id)}>Accept…</button>
              <button className="btn sm btn-ghost" onClick={() => run(() => api(`/crm/offers/${x.id}/reject`, { body: {} }), 'Offer rejected')}>Reject</button></span>)}</td></tr>)}</tbody></table>}
    <p className="muted small">Clients can also review and approve offers themselves in the client portal; that approval is recorded as their authorization.</p>
  </Panel>;
}
