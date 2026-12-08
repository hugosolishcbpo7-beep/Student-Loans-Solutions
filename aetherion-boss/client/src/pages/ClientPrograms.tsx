/** Client file: Monthly Budget Analysis, Debts (system fields, column chooser, export) and the Enrollment Plan screen
 *  (base plans, program snapshot, debts to enroll, custom payment dates). The server validates every change. */
import { useEffect, useRef, useState } from 'react';
import { api, money } from '../api';
import { useApp } from '../state';
import { Badge, Chart3DView, Empty, ErrorNote, Field, Ring3D, useLoad } from '../components/ui';
import { useLayout, layoutFields, formatValue, CustomFieldsForm, changedCustom, type LayoutField } from '../components/CustomFields';
import { arrangeColumns, GridEditor, gridTitle, useGrid, type ColDef } from '../components/GridSettings';
import { LoanEditor, LoansOverview, useLoanColumns } from './StudentLoans';

type Run = (fn: () => Promise<unknown>, ok?: string) => Promise<void>;
const label = (s: string) => (s ?? '').replace(/_/g, ' ');
const toMinor = (s: string) => { const n = Number(String(s ?? '').replace(/[$,\s]/g, '')); return String(s ?? '').trim() === '' ? 0 : Number.isFinite(n) ? Math.round(n * 100) : NaN; };
const dollars = (m: any) => (m ? (Number(m) / 100).toFixed(2) : '');
const d10 = (v: any) => (v ? String(v).slice(0, 10) : '');
/** Dates shown as text read like the calendar: MM/DD/YYYY. */
const usDate = (v: any) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? '')); return m ? `${m[2]}/${m[3]}/${m[1]}` : ''; };
const pct = (n: number) => `${(Number.isFinite(n) ? n : 0).toFixed(2)}%`;
const addMonths = (iso: string, n: number) => { const [y, m, d] = iso.split('-').map(Number); const dt = new Date(Date.UTC(y, m - 1 + n, 1)); const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate(); dt.setUTCDate(Math.min(d, last)); return dt.toISOString().slice(0, 10); };
function downloadCsv(name: string, rows: (string | number)[][]) {
  const csv = rows.map((r) => r.map((c) => { const s = String(c ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = name; a.click(); URL.revokeObjectURL(a.href);
}
const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* per-viewer convenience only */ } } };

// ───────────── Monthly Budget Analysis ─────────────
const INCOME_LINES: [string, string, string][] = [['net_income', 'Net Income', 'Take-home pay after taxes and deductions'], ['alimony', 'Alimony', ''], ['child_support', 'Child Support', ''],
  ['rental_other_income', 'Rental / Other Income', ''], ['social_security', 'Social Security', ''], ['retirement_income', 'Retirement Income', '']];
const EXPENSE_LINES: [string, string, string][] = [['housing', 'Housing', 'Rent or mortgage, HOA, property tax, insurance'], ['transportation', 'Transportation', 'Car payment, insurance, fuel, transit'],
  ['utilities', 'Utilities', 'Electric, gas, water, phone, internet'], ['groceries', 'Groceries', 'Food and household supplies'], ['medical', 'Medical', 'Insurance premiums, prescriptions, care'], ['miscellaneous', 'Miscellaneous', 'Everything else']];
const FORM_KEYS = [...INCOME_LINES, ...EXPENSE_LINES].map(([k]) => k);

export function BudgetAnalysis({ leadId, file, run }: { leadId: string; file: any; run: Run }) {
  const { can } = useApp(); const b = file.budget; const ro = !can('crm.write');
  const name = `${file.client.first_name} ${file.client.last_name}`.trim();
  const [v, setV] = useState<Record<string, string>>({}); const [dirty, setDirty] = useState(false);
  // Lines an administrator added in System Designer (Modules & Fields → Budget lines) join the fixed form.
  const custom: { key: string; label: string; direction: string; help: string | null }[] = b.custom_lines ?? [];
  const INCOME = [...INCOME_LINES, ...custom.filter((c) => c.direction === 'income').map((c) => [c.key, c.label, c.help ?? ''] as [string, string, string])];
  const EXPENSE = [...EXPENSE_LINES, ...custom.filter((c) => c.direction !== 'income').map((c) => [c.key, c.label, c.help ?? ''] as [string, string, string])];
  const KEYS = [...FORM_KEYS, ...custom.map((c) => c.key)];
  // After saving, the form keeps what was typed until the saved figures arrive, so it never flashes the old values.
  const savedRef = useRef(false);
  useEffect(() => { if (savedRef.current) { savedRef.current = false; setDirty(false); } }, [b.form]);
  useEffect(() => { if (!dirty) setV(Object.fromEntries([...FORM_KEYS, ...(b.custom_lines ?? []).map((c: any) => c.key)].map((k) => [k, dollars(b.form?.[k])]))); }, [b.form, b.custom_lines, dirty]);
  const other = b.items.filter((i: any) => !i.form_key || !KEYS.includes(i.form_key));
  const otherIncome = other.filter((i: any) => i.direction === 'income').reduce((s: number, i: any) => s + Number(i.amount_minor), 0);
  const otherExp = other.filter((i: any) => i.direction === 'expense').reduce((s: number, i: any) => s + Number(i.amount_minor), 0);
  const sum = (lines: [string, string, string][]) => lines.reduce((s, [k]) => s + (toMinor(v[k]) || 0), 0);
  const income = sum(INCOME) + otherIncome; const expenses = sum(EXPENSE) + otherExp;
  const debtPay = Number(b.debt_payments_minor ?? 0); const cash = income - expenses;
  const program = file.enrollment && ['draft', 'active', 'paused'].includes(file.enrollment.status) && file.enrollment.include_in_budget ? Number(file.enrollment.monthly_deposit_minor) : 0;
  const bad = KEYS.filter((k) => Number.isNaN(toMinor(v[k])));
  const save = () => run(async () => { await api(`/crm/clients/${leadId}/budget-form`, { method: 'PUT', body: { lines: Object.fromEntries(KEYS.map((k) => [k, toMinor(v[k]) || null])) } }); savedRef.current = true; }, 'Budget saved');
  const clear = () => { if (window.confirm('Clear every line of the budget form? Other budget lines are kept.')) run(async () => { await api(`/crm/clients/${leadId}/budget-form`, { method: 'PUT', body: { lines: Object.fromEntries(KEYS.map((k) => [k, null])) } }); savedRef.current = true; setV(Object.fromEntries(KEYS.map((k) => [k, '']))); }, 'Budget form cleared'); };
  const exportCsv = () => downloadCsv(`budget-${file.client.client_no ?? leadId}.csv`, [['Section', 'Line', 'Monthly amount'],
    ...INCOME.map(([k, l]) => ['Income', l, ((toMinor(v[k]) || 0) / 100).toFixed(2)]), ...EXPENSE.map(([k, l]) => ['Expense', l, ((toMinor(v[k]) || 0) / 100).toFixed(2)]),
    ...other.map((i: any) => [i.direction === 'income' ? 'Income' : 'Expense', i.label, (Number(i.amount_minor) / 100).toFixed(2)]),
    ['Total', 'Total net income', (income / 100).toFixed(2)], ['Total', 'Total expenses', (expenses / 100).toFixed(2)], ['Total', 'Expense %', pct(income ? (expenses / income) * 100 : 0)],
    ['Total', 'DTI (current debt payments / income)', pct(income ? (debtPay / income) * 100 : 0)], ['Total', 'Cash flow', (cash / 100).toFixed(2)]]);
  const line = ([k, l, help]: [string, string, string]) => <label key={k} className="ba-line"><span>{l}{help && <abbr title={help} aria-label={help}> ?</abbr>}</span>
    <span className="ba-money">$<input aria-label={l} inputMode="decimal" disabled={ro} value={v[k] ?? ''} onChange={(e) => { setV({ ...v, [k]: e.target.value }); setDirty(true); }} /></span></label>;
  return <div className="slf-pane budget-analysis">
    <div className="ba-bar">{!ro && <><button className="btn sm btn-gold" disabled={bad.length > 0} onClick={save}>Save Budget</button><button className="btn sm" onClick={clear}>Clear Budget Form</button></>}
      <button className="btn sm btn-ghost" onClick={exportCsv}>Export to CSV</button></div>
    <h4>Monthly Budget Analysis for: {name}</h4>
    <div className="ba-metrics">
      <div><small>Total Net Income</small><b>{money(income)}</b></div><div><small>Total Expenses</small><b>{money(expenses)}</b></div>
      <div><small>Expense %</small><b>{pct(income ? (expenses / income) * 100 : 0)}</b></div>
      <div title={`Current monthly debt payments on file: ${money(debtPay)}`}><small>DTI</small><b>{pct(income ? (debtPay / income) * 100 : 0)}</b></div>
      <div><small>Cash Flow</small><b className={cash < 0 ? 'bad-text' : 'ok-text'}>{money(cash)}</b></div>
      {program > 0 && <div><small>After program payment</small><b className={cash - program < 0 ? 'bad-text' : 'ok-text'}>{money(cash - program)}</b></div>}
    </div>
    {bad.length > 0 && <p className="bad-text small">Enter amounts like 1250.00.</p>}
    <div className="ba-cols">
      <fieldset className="custom-section"><legend>Monthly Income</legend>{INCOME.map(line)}</fieldset>
      <fieldset className="custom-section"><legend>Monthly Expenses</legend>{EXPENSE.map(line)}</fieldset>
    </div>
    {other.length > 0 && <><h4>Other budget lines</h4><table className="table compact"><tbody>{other.map((i: any) => <tr key={i.id}><td>{i.direction}</td><td>{i.label}</td><td className="num">{money(Number(i.amount_minor))}</td>
      {!ro && <td><button className="btn sm btn-ghost" onClick={() => run(() => api(`/crm/budget/${i.id}`, { method: 'DELETE' }), 'Line removed')}>Remove</button></td>}</tr>)}</tbody></table></>}
    <p className="small muted">DTI = current monthly payments on the client's open debts ÷ total net income. Cash flow = income − expenses{program ? '; the enrollment payment is shown separately because it is included in the budget' : ''}.</p>
  </div>;
}

// ───────────── Debts ─────────────
type Col = { key: string; label: string; v: (d: any) => string | number; num?: boolean };
const WHOSE: Record<string, string> = { applicant: 'Applicant', co_applicant: 'Co-applicant', joint: 'Joint' };
const COLS: Col[] = [
  { key: 'creditor', label: 'Creditor', v: (d) => d.creditor_name }, { key: 'collection', label: 'Collection', v: (d) => d.collector_name ?? '' },
  { key: 'account', label: 'Account #', v: (d) => (d.account_last4 ? `…${d.account_last4}` : '') }, { key: 'type', label: 'Debt Type', v: (d) => label(d.kind) },
  { key: 'current', label: 'Current Amount', v: (d) => money(Number(d.current_balance_minor)), num: true }, { key: 'original', label: 'Original Amount', v: (d) => (d.original_balance_minor != null ? money(Number(d.original_balance_minor)) : ''), num: true },
  { key: 'whose', label: 'Whose Debt', v: (d) => WHOSE[d.whose_debt] ?? 'Applicant' }, { key: 'payment', label: 'Current Payment', v: (d) => (d.monthly_payment_minor != null ? money(Number(d.monthly_payment_minor)) : ''), num: true },
  { key: 'last_payment', label: 'Last Payment Date', v: (d) => d10(d.last_payment_date) }, { key: 'apr', label: 'APR', v: (d) => (d.apr_bp != null ? `${(d.apr_bp / 100).toFixed(2)}%` : ''), num: true },
  { key: 'summons', label: 'Summons', v: (d) => (d.has_summons ? 'Yes' : 'No') }, { key: 'poa', label: 'POA Sent', v: (d) => d10(d.poa_sent_on) },
  { key: 'summons_date', label: 'Summons Date', v: (d) => d10(d.summons_on) }, { key: 'court', label: 'Court Date', v: (d) => d10(d.court_on) }, { key: 'discovery', label: 'Discovery Date', v: (d) => d10(d.discovery_on) },
  { key: 'third_party', label: 'Third-party Acct #', v: (d) => (d.third_party_account_last4 ? `…${d.third_party_account_last4}` : '') },
  { key: 'enrolled', label: 'Enrolled Amount', v: (d) => (d.enrolled_balance_minor != null ? money(Number(d.enrolled_balance_minor)) : ''), num: true },
  { key: 'detail', label: 'Loan detail', v: (d) => (d.kind?.startsWith('student_loan') ? [d.servicer, d.loan_program && label(d.loan_program), d.repayment_plan && label(d.repayment_plan), d.loan_status && label(d.loan_status)].filter(Boolean).join(' · ') : '') },
  { key: 'status', label: 'Status', v: (d) => label(d.status) },
];
const DEFAULT_COLS = ['creditor', 'collection', 'account', 'type', 'current', 'whose', 'payment', 'last_payment', 'summons', 'status'];
const ENROLLED = ['enrolled', 'in_negotiation', 'settled'];
const DEBT_KINDS: [string, string][] = [['credit_card', 'Credit card'], ['medical', 'Medical'], ['personal_loan', 'Personal loan'], ['student_loan_federal', 'Student loan — federal'],
  ['student_loan_private', 'Student loan — private'], ['auto', 'Auto'], ['collection', 'Collection'], ['mca', 'MCA'], ['other', 'Other']];
const LOAN_PROGRAMS = ['direct_subsidized', 'direct_unsubsidized', 'direct_plus', 'direct_consolidation', 'ffel', 'perkins', 'private'];
const LOAN_STATUSES = ['in_school', 'grace', 'in_repayment', 'deferment', 'forbearance', 'delinquent', 'default'];
const debtTone = (s: string): any => ({ settled: 'ok', paid_off: 'ok', in_negotiation: 'cyan', enrolled: 'gold', pending_review: 'muted', excluded: 'muted', withdrawn: 'muted' }[s] ?? 'muted');
const valTone = (s: string): any => ({ requested: 'gold', validated: 'warn', not_validated: 'ok', no_response: 'ok', not_requested: 'muted' }[s] ?? 'muted');

function DebtForm({ init, onSave, onCancel, layout }: { init: any; onSave: (body: any) => void; onCancel: () => void; layout: ReturnType<typeof useLayout> }) {
  const [d, setD] = useState<any>(init);
  const student = d.kind?.startsWith('student_loan');
  const set = (k: string) => (e: any) => setD({ ...d, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const date = (k: string, l: string) => <Field label={l}><input type="date" aria-label={l} value={d[k] ?? ''} onChange={set(k)} /></Field>;
  const body = () => {
    const b: any = { kind: d.kind, creditor_name: d.creditor_name.trim(), current_balance_minor: toMinor(d.current_balance), collector_name: d.collector_name.trim() || null,
      account_last4: d.account_last4 || null, third_party_account_last4: d.third_party_account_last4 || null, original_balance_minor: d.original_balance ? toMinor(d.original_balance) : null,
      apr_bp: d.apr ? Math.round(Number(d.apr) * 100) : null, monthly_payment_minor: d.monthly_payment ? toMinor(d.monthly_payment) : null, whose_debt: d.whose_debt,
      last_payment_date: d.last_payment_date || null, has_summons: !!d.has_summons, poa_sent_on: d.poa_sent_on || null, summons_on: d.summons_on || null, court_on: d.court_on || null, discovery_on: d.discovery_on || null };
    if (student) for (const k of ['servicer', 'loan_program', 'repayment_plan', 'loan_status']) b[k] = d[k] || null;
    const c = changedCustom(layout, init.custom ?? {}, d.custom ?? {});
    if (Object.keys(c).length) b.custom = c;
    return b;
  };
  const ok = d.creditor_name.trim().length >= 2 && toMinor(d.current_balance) >= 0 && String(d.current_balance).trim() !== '';
  return <div className="note"><h4>System Fields</h4><div className="form-grid">
    <Field label="Debt type"><select aria-label="Debt type" value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value, loan_program: '' })}>{DEBT_KINDS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
    <Field label={student ? 'Lender / holder *' : 'Original creditor *'}><input aria-label="Original creditor" value={d.creditor_name} onChange={set('creditor_name')} /></Field>
    <Field label="Account # — last 4" hint="Full account numbers are not stored."><input aria-label="Account last 4" inputMode="numeric" maxLength={4} value={d.account_last4} onChange={(e) => setD({ ...d, account_last4: e.target.value.replace(/\D/g, '') })} /></Field>
    <Field label="Collection / debt buyer"><input aria-label="Collection or debt buyer" value={d.collector_name} onChange={set('collector_name')} /></Field>
    <Field label="Third-party account # — last 4"><input aria-label="Third-party account last 4" inputMode="numeric" maxLength={4} value={d.third_party_account_last4} onChange={(e) => setD({ ...d, third_party_account_last4: e.target.value.replace(/\D/g, '') })} /></Field>
    <Field label="Original debt amount"><input aria-label="Original debt amount" inputMode="decimal" value={d.original_balance} onChange={set('original_balance')} /></Field>
    <Field label="Current debt amount *" hint="Used for the enrollment calculation."><input aria-label="Current debt amount" inputMode="decimal" value={d.current_balance} onChange={set('current_balance')} /></Field>
    <Field label="Current payment" hint="Usually at least 2% of the debt."><input aria-label="Current payment" inputMode="decimal" value={d.monthly_payment} onChange={set('monthly_payment')} /></Field>
    <Field label={student ? 'Interest rate %' : 'APR %'}><input aria-label="APR" inputMode="decimal" value={d.apr} onChange={set('apr')} /></Field>
    <Field label="Whose debt"><select aria-label="Whose debt" value={d.whose_debt} onChange={set('whose_debt')}>{Object.entries(WHOSE).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
    {date('last_payment_date', 'Last payment date')}
    <label className="check"><input type="checkbox" checked={!!d.has_summons} onChange={set('has_summons')} /> Has summons / judgment</label>
    {date('poa_sent_on', 'POA sent date')}{date('summons_on', 'Summons date')}{date('court_on', 'Court date')}{date('discovery_on', 'Discovery date')}
    {student && <>
      <Field label="Servicer"><input aria-label="Servicer" value={d.servicer} onChange={set('servicer')} /></Field>
      <Field label="Loan program"><select aria-label="Loan program" value={d.loan_program} onChange={set('loan_program')}><option value="">—</option>{LOAN_PROGRAMS.filter((x) => (d.kind === 'student_loan_private' ? x === 'private' : x !== 'private')).map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
      <Field label="Repayment plan"><select aria-label="Repayment plan" value={d.repayment_plan} onChange={set('repayment_plan')}><option value="">—</option>{['standard', 'graduated', 'extended', 'income_driven', 'other'].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
      <Field label="Loan status"><select aria-label="Loan status" value={d.loan_status} onChange={set('loan_status')}><option value="">—</option>{LOAN_STATUSES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
    </>}
  </div>{layout && <CustomFieldsForm layout={layout} value={d.custom ?? {}} onChange={(c) => setD({ ...d, custom: c })} />}
  <div className="row"><button className="btn btn-gold" disabled={!ok} onClick={() => onSave(body())}>Save</button><button className="btn btn-ghost" onClick={onCancel}>Cancel</button></div></div>;
}
const formOf = (x: any, kind: string) => x ? {
  kind: x.kind, creditor_name: x.creditor_name ?? '', collector_name: x.collector_name ?? '', account_last4: x.account_last4 ?? '', third_party_account_last4: x.third_party_account_last4 ?? '',
  current_balance: x.current_balance_minor != null ? (Number(x.current_balance_minor) / 100).toFixed(2) : '', original_balance: dollars(x.original_balance_minor), apr: x.apr_bp != null ? (x.apr_bp / 100).toString() : '', monthly_payment: dollars(x.monthly_payment_minor),
  whose_debt: x.whose_debt ?? 'applicant', last_payment_date: d10(x.last_payment_date), has_summons: !!x.has_summons, poa_sent_on: d10(x.poa_sent_on), summons_on: d10(x.summons_on), court_on: d10(x.court_on), discovery_on: d10(x.discovery_on),
  servicer: x.servicer ?? '', loan_program: x.loan_program ?? '', repayment_plan: x.repayment_plan ?? '', loan_status: x.loan_status ?? '', custom: { ...(x.custom ?? {}) } }
  : { kind, creditor_name: '', collector_name: '', account_last4: '', third_party_account_last4: '', current_balance: '', original_balance: '', apr: '', monthly_payment: '', whose_debt: 'applicant',
    last_payment_date: '', has_summons: false, poa_sent_on: '', summons_on: '', court_on: '', discovery_on: '', servicer: '', loan_program: '', repayment_plan: '', loan_status: '', custom: {} };

export function DebtsBoard({ leadId, debts, run, only, defaultKind = 'credit_card', dv, clientNo }: { leadId: string; debts: any[]; run: Run; only?: (d: any) => boolean; defaultKind?: string; dv: boolean; clientNo?: string }) {
  const { can } = useApp(); const ro = !can('crm.write');
  const layout = useLayout('debts');
  // custom debt fields become columns too (Customize → tick them)
  const ALL: Col[] = [...COLS, ...layoutFields(layout).map((f: LayoutField) => ({ key: `cf_${f.key}`, label: f.label, v: (d: any) => { const x = formatValue(f, d.custom?.[f.key]); return x === '—' ? '' : x; } }))];
  const [cols, setCols] = useState<string[]>(() => { try { return JSON.parse(store.get('aeth.debtCols') ?? 'null') ?? DEFAULT_COLS; } catch { return DEFAULT_COLS; } });
  const [picking, setPicking] = useState(false); const [editing, setEditing] = useState<any>(null);
  const list = only ? debts.filter(only) : debts;
  const shown: Col[] = ALL.filter((c) => cols.includes(c.key)).concat(dv ? [{ key: 'validation', label: 'Validation', v: (d: any) => label(d.validation_status) }] : []);
  const toggle = (k: string) => { const next = ALL.map((c) => c.key).filter((c) => (c === k ? !cols.includes(k) : cols.includes(c))); setCols(next); store.set('aeth.debtCols', JSON.stringify(next)); };
  const active = list.filter((d) => !['withdrawn', 'excluded'].includes(d.status));
  const enrolled = list.filter((d) => ENROLLED.includes(d.status)); const notEnrolled = list.filter((d) => !ENROLLED.includes(d.status));
  const sum = (xs: any[], f: (d: any) => number) => xs.reduce((s, d) => s + (f(d) || 0), 0);
  const save = (body: any) => run(async () => {
    if (editing.id) await api(`/crm/debts/${editing.id}`, { method: 'PATCH', body });
    else await api(`/crm/clients/${leadId}/debts`, { body: Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null && v !== '')) });
    setEditing(null);
  }, editing?.id ? 'Debt updated' : 'Debt added');
  const exportRows = (columns: Col[], rows: any[]) => [columns.map((c) => c.label), ...rows.map((d) => columns.map((c) => c.v(d)))];
  const table = (title: string, rows: any[]) => <><h4>{title} <small className="muted">({rows.length})</small></h4>
    {rows.length === 0 ? <p className="muted small">None.</p> : <div className="table-scroll"><table className="table compact"><thead><tr>{shown.map((c) => <th key={c.key} className={c.num ? 'num' : ''}>{c.label}</th>)}{!ro && <th />}</tr></thead>
      <tbody>{rows.map((d) => <tr key={d.id}>{shown.map((c) => <td key={c.key} className={c.num ? 'num' : ''}>{c.key === 'status' ? <Badge tone={debtTone(d.status)}>{c.v(d)}</Badge> : c.key === 'validation' ? <Badge tone={valTone(d.validation_status)}>{c.v(d)}</Badge> : c.key === 'creditor' ? <b>{c.v(d)}</b> : c.v(d)}</td>)}
        {!ro && <td className="nowrap">{d.status !== 'settled' && <button className="btn sm btn-ghost" onClick={() => setEditing({ ...formOf(d, d.kind), id: d.id })}>Edit</button>}
          {d.status === 'pending_review' && <button className="btn sm btn-ghost" onClick={() => run(() => api(`/crm/debts/${d.id}`, { method: 'PATCH', body: { status: 'excluded' } }), 'Debt excluded')}>Exclude</button>}
          {d.status === 'excluded' && <button className="btn sm btn-ghost" onClick={() => run(() => api(`/crm/debts/${d.id}`, { method: 'PATCH', body: { status: 'pending_review' } }))}>Include</button>}</td>}</tr>)}</tbody></table></div>}</>;
  return <div className="slf-pane debts-board">
    <div className="ba-metrics">
      <div><small>Total Accounts</small><b>{active.length}</b></div><div><small>Current Debt Amount</small><b>{money(sum(active, (d) => Number(d.current_balance_minor)))}</b></div>
      <div><small>Enrolled Original Debt Amount</small><b>{money(sum(enrolled, (d) => Number(d.enrolled_balance_minor ?? d.current_balance_minor)))}</b></div>
      <div><small>Total Current Payments</small><b>{money(sum(active, (d) => Number(d.monthly_payment_minor ?? 0)))}</b></div>
    </div>
    <div className="row wrap">
      {!ro && !editing && <button className="btn sm btn-gold" onClick={() => setEditing({ ...formOf(null, defaultKind) })}>{defaultKind.startsWith('student_loan') ? 'Add loan' : 'Add debt'}</button>}
      <span className="spacer" />
      <button className="btn sm btn-ghost" onClick={() => downloadCsv(`debts-view-${clientNo ?? leadId}.csv`, exportRows(shown, list))}>Export Current View</button>
      <button className="btn sm btn-ghost" onClick={() => downloadCsv(`debts-full-${clientNo ?? leadId}.csv`, exportRows(ALL, list))}>Export Full Report</button>
      <button className="btn sm btn-ghost" aria-expanded={picking} onClick={() => setPicking(!picking)}>Customize</button>
    </div>
    {picking && <div className="note col-picker"><b>Columns</b><div className="row wrap">{ALL.map((c) => <label key={c.key} className="check"><input type="checkbox" checked={cols.includes(c.key)} onChange={() => toggle(c.key)} /> {c.label}</label>)}</div>
      <button className="btn-link" onClick={() => { setCols(DEFAULT_COLS); store.set('aeth.debtCols', JSON.stringify(DEFAULT_COLS)); }}>Reset to default</button></div>}
    {editing && <DebtForm key={editing.id ?? 'new'} init={editing} onSave={save} onCancel={() => setEditing(null)} layout={layout} />}
    {list.length === 0 ? <Empty>Nothing recorded yet.</Empty> : <>{table('Enrolled Debts', enrolled)}{table('Not Enrolled Debts', notEnrolled)}</>}
  </div>;
}

// ───────────── Enrollment Plan ─────────────
type Plan = { key: string; name: string; program: string; term_months: number; fee_pct: number; description?: string; active?: boolean };
const PROGRAM_TITLE: Record<string, string> = { debt_settlement: 'Debt Settlement', student_loan: 'Student Loan', mca_debt_resolution: 'MCA Debt Resolution' };

function DatesDialog({ title, dates, locked, onSave, onClose }: { title: string; dates: string[]; locked?: boolean[]; onSave: (d: string[]) => void; onClose: () => void }) {
  const [d, setD] = useState(dates);
  const badOrder = d.some((x, i) => !x || (i > 0 && x <= d[i - 1]));
  return <div className="modal-backdrop" role="presentation"><div className="modal" role="dialog" aria-label={title}>
    <div className="row between"><h3>{title}</h3><button className="btn btn-ghost" onClick={onClose} aria-label="Close">×</button></div>
    <div className="dates-list">{d.map((x, i) => <label key={i} className="ba-line"><span>Payment {i + 1}</span><input type="date" aria-label={`Payment ${i + 1} date`} disabled={locked?.[i]} value={x} onChange={(e) => { const n = [...d]; n[i] = e.target.value; setD(n); }} /></label>)}</div>
    {badOrder && <p className="bad-text small">Dates must be filled in and in order.</p>}
    <div className="row"><button className="btn btn-gold" disabled={badOrder} onClick={() => onSave(d)}>Update Dates</button><button className="btn btn-ghost" onClick={onClose}>Cancel</button></div>
  </div></div>;
}

/** Change the payment schedule on the spot: a quick "next payment on … then every month on day …" (optionally one new
 *  amount), or edit each payment's date and amount, add payments and remove scheduled ones. Processed payments are locked. */
function ScheduleEditor({ deps, onClose, onSave, onReschedule, onReopen }: { deps: any[]; onClose: () => void; onReopen: (depId: string, reason: string) => Promise<boolean>;
  onSave: (b: { dates: { seq: number; due_date: string; amount_minor: number }[]; add: { due_date: string; amount_minor: number }[]; remove: number[] }) => void;
  onReschedule: (b: { first_date: string; recurring_day: number; amount_minor?: number }) => void }) {
  const live = deps.filter((x) => x.status !== 'cancelled');
  const [rows, setRows] = useState(live.map((x) => ({ id: x.id as string, seq: x.seq, due: d10(x.due_date), amt: (Number(x.amount_minor) / 100).toFixed(2), status: x.status, remove: false })));
  const undo = async (i: number) => {
    const r = rows[i]; const reason = window.prompt(`Undo payment #${r.seq} (${r.status})? It goes back to scheduled so you can change its date and amount or remove it.

Reason (kept on the client's timeline):`)?.trim();
    if (!reason || reason.length < 3) return;
    if (await onReopen(r.id, reason)) setRows(rows.map((x, j) => (j === i ? { ...x, status: 'scheduled' } : x)));
  };
  const [added, setAdded] = useState<{ due: string; amt: string }[]>([]);
  const nextSched = live.find((x) => x.status === 'scheduled');
  const [first, setFirst] = useState(nextSched ? d10(nextSched.due_date) : ''); const [day, setDay] = useState(nextSched ? String(Number(d10(nextSched.due_date).slice(8))) : '1'); const [allAmt, setAllAmt] = useState('');
  const today = new Date().toISOString().slice(0, 10);
  const amtOk = (v: string) => /^\d+(\.\d{1,2})?$/.test(v.trim()) && Number(v) > 0;
  const kept = [...rows.filter((r) => !r.remove).map((r) => r.due), ...added.map((a) => a.due)];
  const problems = [
    ...(rows.some((r) => { const o = live.find((x) => x.seq === r.seq)!; return !r.remove && r.status === 'scheduled' && (!r.due || (r.due !== d10(o.due_date) && r.due < today)); }) || added.some((a) => !a.due || a.due < today) ? ['a changed or new payment needs a date from today on'] : []),
    ...(new Set(kept).size !== kept.length ? ['two payments are on the same day'] : []),
    ...(rows.some((r) => !r.remove && !amtOk(r.amt)) || added.some((a) => !amtOk(a.amt)) ? ['every payment needs an amount above $0'] : []),
  ];
  const changed = rows.filter((r) => { const o = live.find((x) => x.seq === r.seq)!; return !r.remove && r.status === 'scheduled' && (r.due !== d10(o.due_date) || Math.round(Number(r.amt) * 100) !== Number(o.amount_minor) || o.status !== 'scheduled'); });
  const dirty = changed.length > 0 || added.length > 0 || rows.some((r) => r.remove);
  return <div className="modal-backdrop" role="presentation"><div className="modal schedule-editor" role="dialog" aria-label="Change payment dates and amounts">
    <div className="row between"><h3>Change payment dates &amp; amounts</h3><button className="btn btn-ghost" onClick={onClose} aria-label="Close">×</button></div>
    {nextSched && <div className="note"><b>Quick change</b> <small className="muted">— moves every remaining payment</small>
      <div className="row wrap">
        <Field label="Next payment date"><input type="date" aria-label="Next payment date" min={today} value={first} onChange={(e) => setFirst(e.target.value)} /></Field>
        <Field label="Then every month on day"><select aria-label="Recurring day of the month" value={day} onChange={(e) => setDay(e.target.value)}>{Array.from({ length: 31 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}{i + 1 >= 29 ? ' (or month end)' : ''}</option>)}</select></Field>
        <Field label="New amount for each (optional)"><input aria-label="New amount for each payment" inputMode="decimal" placeholder="keep" value={allAmt} onChange={(e) => setAllAmt(e.target.value)} /></Field>
        <button className="btn btn-gold" disabled={!first || first < today || (!!allAmt.trim() && !amtOk(allAmt))} onClick={() => onReschedule({ first_date: first, recurring_day: Number(day), ...(allAmt.trim() ? { amount_minor: Math.round(Number(allAmt) * 100) } : {}) })}>Apply to all remaining</button>
      </div></div>}
    <b>Or edit each payment</b>
    <div className="dates-list"><table className="table compact"><thead><tr><th>#</th><th>Date</th><th>Amount ($)</th><th>Status</th><th /></tr></thead><tbody>
      {rows.map((r, i) => { const locked = r.status !== 'scheduled'; return <tr key={r.seq} className={r.remove ? 'muted' : ''}>
        <td>{r.seq}</td>
        <td><input type="date" aria-label={`Payment ${r.seq} date`} disabled={locked || r.remove} min={today} value={r.due} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, due: e.target.value } : x)))} /></td>
        <td><input aria-label={`Payment ${r.seq} amount`} inputMode="decimal" disabled={locked || r.remove} value={r.amt} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, amt: e.target.value } : x)))} /></td>
        <td>{locked ? <Badge tone={r.status === 'cleared' ? 'ok' : r.status === 'returned' ? 'bad' : 'muted'}>{r.status}</Badge> : r.remove ? 'will be removed' : 'scheduled'}</td>
        <td>{locked ? <button className="btn sm" title="Set this payment back to scheduled to change or remove it" onClick={() => undo(i)}>Undo {r.status}</button>
          : <button className="btn sm btn-ghost" onClick={() => setRows(rows.map((x, j) => (j === i ? { ...x, remove: !x.remove } : x)))}>{r.remove ? 'Keep' : 'Remove'}</button>}</td></tr>; })}
      {added.map((a, i) => <tr key={`n${i}`}><td>new</td>
        <td><input type="date" aria-label={`New payment ${i + 1} date`} min={today} value={a.due} onChange={(e) => setAdded(added.map((x, j) => (j === i ? { ...x, due: e.target.value } : x)))} /></td>
        <td><input aria-label={`New payment ${i + 1} amount`} inputMode="decimal" value={a.amt} onChange={(e) => setAdded(added.map((x, j) => (j === i ? { ...x, amt: e.target.value } : x)))} /></td>
        <td>new</td><td><button className="btn sm btn-ghost" onClick={() => setAdded(added.filter((_, j) => j !== i))}>Remove</button></td></tr>)}
    </tbody></table></div>
    <div className="row"><button className="btn sm" onClick={() => setAdded([...added, { due: '', amt: live.length ? (Number(live[live.length - 1].amount_minor) / 100).toFixed(2) : '' }])}>+ Add a payment</button></div>
    {problems.length > 0 && dirty && <p className="bad-text small">To save: {problems.join(' · ')}.</p>}
    <div className="row"><button className="btn btn-gold" disabled={!dirty || problems.length > 0} onClick={() => onSave({
      dates: changed.map((r) => ({ seq: r.seq, due_date: r.due, amount_minor: Math.round(Number(r.amt) * 100) })),
      add: added.map((a) => ({ due_date: a.due, amount_minor: Math.round(Number(a.amt) * 100) })), remove: rows.filter((r) => r.remove).map((r) => r.seq) })}>Save changes</button>
      <button className="btn btn-ghost" onClick={onClose}>Cancel</button></div>
    <small className="muted">Processed payments (cleared, returned, skipped) are locked until you press Undo (a reason is required). Payments are kept in date order and renumbered. Every change is recorded on the client's timeline.</small>
  </div></div>;
}

/** ⚙ Base plans (super admin only): the plans in "Select a base plan" and the custodial accounts, for everyone. Saved as the
 *  System Designer "Enrollment Plans" document (versioned; roll back in System Designer). A plan already used by an
 *  enrollment can be switched off (inactive) instead of deleted; enrollments keep their own copy of the plan's terms. */
function PlansEditor({ doc, onClose, onSaved }: { doc: any; onClose: () => void; onSaved: () => void }) {
  type Row = { key: string; name: string; program: string; term_months: string; fee_pct: string; description: string; active: boolean };
  const [rows, setRows] = useState<Row[]>(() => (doc.plans ?? []).map((p: any) => ({ key: p.key, name: p.name, program: p.program, term_months: String(p.term_months), fee_pct: String(p.fee_pct), description: p.description ?? '', active: p.active !== false })));
  const [custodial, setCustodial] = useState<string>((doc.custodial_accounts ?? []).join('\n'));
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null);
  const upd = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: number) => { const j = i + d; if (j < 0 || j >= rows.length) return; const n = [...rows]; [n[i], n[j]] = [n[j], n[i]]; setRows(n); };
  const slug = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'p_$1').slice(0, 50) || 'plan';
  // a new plan goes to the top of the list, with its name box ready to type in
  const [focusNew, setFocusNew] = useState(false);
  const add = (program: string) => { setRows([{ key: '', name: '', program, term_months: program === 'student_loan' ? '1' : '24', fee_pct: program === 'student_loan' ? '0' : '20', description: '', active: true }, ...rows]); setFocusNew(true); };
  const bad = rows.map((r) => (r.name.trim().length < 2 ? 'name' : !(Number(r.term_months) >= 1 && Number(r.term_months) <= 84 && Number.isInteger(Number(r.term_months))) ? 'payments (1–84)' : !(Number(r.fee_pct) >= 0 && Number(r.fee_pct) <= 35) ? 'fee % (0–35)' : ''));
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const used = new Set<string>();
      const plans = rows.map((r) => { let k = r.key || slug(r.name); const base = k; let n = 2; while (used.has(k)) k = `${base}_${n++}`; used.add(k);
        return { key: k, name: r.name.trim().slice(0, 120), program: r.program, term_months: Number(r.term_months), fee_pct: Number(r.fee_pct), ...(r.description.trim() ? { description: r.description.trim().slice(0, 300) } : {}), active: r.active }; });
      const document = { plans, custodial_accounts: custodial.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 20) };
      const d = await api<any>('/designer/configs', { body: { kind: 'plans', key: 'enrollment', scope_level: 'tenant', document } });
      await api(`/designer/configs/${d.id}/publish`, { body: { acknowledge_warnings: true } });
      onSaved();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return <div className="pdf-modal tabs-editor plans-editor" role="dialog" aria-modal="true" aria-label="Base plans">
    <div className="row between wrap"><b>Base plans — for every user and account</b><span className="row"><button className="btn btn-gold" disabled={busy || bad.some(Boolean)} onClick={save}>{busy ? 'Saving…' : 'Save for everyone'}</button><button className="btn" onClick={onClose}>Close</button></span></div>
    <p className="small muted">Add, rename, reorder (↑ ↓), switch off or delete plans. Picking a plan fills the program, number of payments and fee % on a new enrollment (agents can still adjust them). Every change is versioned in System Designer → Enrollment Plans.</p>
    <ErrorNote error={err} />
    <div className="row wrap"><b>Add a plan:</b>{Object.entries(PROGRAM_TITLE).map(([k, t]) => <button key={k} className="btn sm btn-gold" onClick={() => add(k)}>+ {t} plan</button>)}</div>
    <div style={{ overflow: 'auto', maxHeight: '50vh' }}><table className="table compact"><thead><tr><th>Order</th><th>Plan name</th><th>Program</th><th className="num">Payments</th><th className="num">Fee %</th><th>Description</th><th>Active</th><th /></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i} className={r.active ? '' : 'muted'}>
        <td className="nowrap"><button className="btn sm btn-ghost" aria-label={`Move ${r.name} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button><button className="btn sm btn-ghost" aria-label={`Move ${r.name} down`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}>↓</button></td>
        <td><input aria-label="Plan name" maxLength={120} value={r.name} style={{ minWidth: 300 }} autoFocus={focusNew && i === 0} onFocus={() => setFocusNew(false)}
          onChange={(e) => upd(i, { name: e.target.value })} placeholder="Type the plan name, e.g. Student Loans — 6 Monthly Payments" />{bad[i] && <small className="bad-text"> check {bad[i]}</small>}</td>
        <td><select aria-label="Plan program" value={r.program} onChange={(e) => upd(i, { program: e.target.value })}>{Object.entries(PROGRAM_TITLE).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></td>
        <td className="num"><input aria-label="Number of payments" inputMode="numeric" style={{ width: 60 }} value={r.term_months} onChange={(e) => upd(i, { term_months: e.target.value.replace(/\D/g, '') })} /></td>
        <td className="num"><input aria-label="Fee percent" inputMode="decimal" style={{ width: 60 }} value={r.fee_pct} onChange={(e) => upd(i, { fee_pct: e.target.value })} /></td>
        <td><input aria-label="Plan description" maxLength={300} value={r.description} onChange={(e) => upd(i, { description: e.target.value })} /></td>
        <td><input type="checkbox" aria-label={`${r.name} active`} checked={r.active} onChange={(e) => upd(i, { active: e.target.checked })} /></td>
        <td><button className="btn sm btn-ghost" aria-label={`Delete ${r.name}`} onClick={() => { if (window.confirm(`Delete the plan “${r.name || 'new plan'}”? Enrollments already made with it are not changed.`)) setRows(rows.filter((_, j) => j !== i)); }}>Delete</button></td>
      </tr>)}</tbody></table></div>
    {bad.some(Boolean) && <p className="bad-text small">Fill in the highlighted plan (name, payments 1–84, fee 0–35) to save.</p>}
    <Field label="Custodial accounts — one per line"><textarea aria-label="Custodial accounts" rows={3} value={custodial} onChange={(e) => setCustodial(e.target.value)} placeholder="e.g. NMI" /></Field>
  </div>;
}

const ENROLLMENT_TITLES: [string, string][] = [['payment_schedule', 'Payment Schedule'], ['enrolled_accounts', 'Enrolled Accounts'], ['program_snapshot', 'Program Snapshot'], ['choose_debts', 'Choose Debts To Enroll'],
  ['payment_method', 'Payment method'], ['base_plan', 'Select a base plan'], ['number_of_payments', 'Number of payments'], ['fee', 'Fee %'],
  ['first_date', 'Recurring start date'], ['monthly_payment', 'Monthly payment'], ['custodial', 'Custodial account']];
export function EnrollmentPlan({ leadId, file, run }: { leadId: string; file: any; run: Run }) {
  const { can } = useApp(); const e = file.enrollment; const ro = !can('crm.write');
  // headings and labels the super admin can rename for everyone (⚙ Customize)
  const egrid = useGrid('enrollment'); const [ecustom, setEcustom] = useState(false);
  const T = (k: string, d: string) => gridTitle(egrid.doc, k, d);
  // fields the super admin created on this tab (⚙ Customize → + New field): shown on the plan, one value per enrollment
  const efieldDefs: ColDef[] = egrid.doc.columns.filter((c) => c.key.startsWith('x_')).map((c) => ({ key: c.key, label: c.label ?? c.key.slice(2) }));
  const efields = arrangeColumns(efieldDefs, egrid.doc).filter((c) => c.shown);
  const saveEField = (key: string, value: string) => { if ((e?.custom?.[key] ?? '') === value.trim()) return;
    run(() => api(`/crm/enrollments/${e.id}/custom`, { method: 'PUT', body: { [key]: value } }), 'Saved'); };
  const plansDoc = useLoad(() => api('/designer/effective/plans/enrollment').then((r: any) => r.effective ?? {}).catch(() => ({})));
  const [plansOpen, setPlansOpen] = useState(false);
  const customizeBar = can('designer.write') ? <div className="row" style={{ justifyContent: 'flex-end' }}>
    <button className="btn sm btn-ghost" onClick={() => setPlansOpen(true)} title="Add, edit or remove base plans and custodial accounts — for everyone">⚙ Base plans</button>
    <button className="btn sm btn-ghost" onClick={() => setEcustom(true)}>⚙ Customize</button>
    {ecustom && <GridEditor gridKey="enrollment" title="Enrollment tab" defs={efieldDefs} doc={egrid.doc} titles={ENROLLMENT_TITLES} newColumns
      extra={<div className="row wrap" style={{ margin: '6px 0 10px' }}>
        <button className="btn btn-gold" onClick={() => { setEcustom(false); setPlansOpen(true); }}>Edit base plans</button>
        <button className="btn" onClick={() => { setEcustom(false); window.dispatchEvent(new Event('aeth:edit-tabs')); }}>Edit client tabs (add, rename, delete)</button>
        <small className="muted">Base plans: add, rename, change payments and fees, switch off or delete. Tabs: every tab of the client file.</small></div>}
      onClose={() => setEcustom(false)} onSaved={() => { setEcustom(false); egrid.reload(); }} />}
    {plansOpen && <PlansEditor doc={plansDoc.data ?? {}} onClose={() => setPlansOpen(false)} onSaved={() => { setPlansOpen(false); plansDoc.reload(); }} />}</div> : null;
  const plans: Plan[] = (plansDoc.data?.plans ?? []).filter((p: Plan) => p.active !== false);
  const custodials: string[] = plansDoc.data?.custodial_accounts ?? [];
  const eligible = file.debts.filter((d: any) => d.status === 'pending_review');
  const open = e && ['draft', 'active', 'paused'].includes(e.status);
  const defProgram = file.client.file_type === 'student_loan' ? 'student_loan' : file.client.file_type === 'mca_debt_resolution' ? 'mca_debt_resolution' : 'debt_settlement';
  const [f, setF] = useState<any>(null); const [datesOpen, setDatesOpen] = useState(false); const [reason, setReason] = useState('');
  const [schedOpen, setSchedOpen] = useState(false); const [editPlan, setEditPlan] = useState<any>(null); const [acct, setAcct] = useState<Set<string> | null>(null);
  // the account details as on the Loans tab (its columns, e.g. Account Number), and editing an account right here
  const lc = useLoanColumns(); const debtLayout = useLayout('debts'); const [editAcct, setEditAcct] = useState<any>(null);
  const cards = useLoad<any[]>(() => api(`/crm/clients/${leadId}/payment-cards`), [leadId]);
  const banks = useLoad<any[]>(() => api(`/crm/clients/${leadId}/bank-accounts`), [leadId]);
  const start = () => setF({ plan_key: '', program: defProgram, term: '24', fee_pct: '25', start: addMonths(new Date().toISOString().slice(0, 10), 1), deposit: '', include_in_budget: false,
    custodial: custodials[0] ?? '', debt_ids: eligible.map((d: any) => d.id), custom: null as string[] | null, override: '', amounts: {} as Record<number, string>, method: '' });
  const student = f?.program === 'student_loan';
  const pickPlan = (k: string) => { const p = plans.find((x) => x.key === k); setF({ ...f, plan_key: k, ...(p ? { program: p.program, term: String(p.term_months), fee_pct: String(p.fee_pct) } : {}), custom: null }); };
  const sel = f ? eligible.filter((d: any) => f.debt_ids.includes(d.id)) : [];
  const totalDebt = sel.reduce((s: number, d: any) => s + Number(d.current_balance_minor), 0);
  const currentPay = sel.reduce((s: number, d: any) => s + Number(d.monthly_payment_minor ?? 0), 0);
  const term = Number(f?.term) || 0; const dep = f ? toMinor(f.deposit) : 0; const fees = Math.round(totalDebt * (Number(f?.fee_pct) || 0) / 100);
  const schedule: string[] = f ? (f.custom ?? (f.start ? Array.from({ length: Math.min(term, 84) }, (_, i) => addMonths(f.start, i)) : [])) : [];
  const available = Number(file.budget.net_minor);
  // a student-loan service plan is not a savings deposit: the budget test does not apply to it
  const fits = student || (dep > 0 && file.budget.items.length > 0 && available >= dep);
  const suggest = term > 0 ? Math.ceil((totalDebt + fees) / term) : 0;
  // each payment's amount: the one typed on its row, or the monthly payment
  const amountAt = (i: number) => (f?.amounts?.[i] != null && String(f.amounts[i]).trim() !== '' ? toMinor(f.amounts[i]) : dep);
  const amountsList = schedule.map((_, i) => amountAt(i));
  const amountsBad = amountsList.some((a) => !(a > 0) || Number.isNaN(a));
  const customAmounts = f && Object.values(f.amounts ?? {}).some((v) => String(v).trim() !== '');
  const setRowDate = (i: number, v: string) => { const next = [...schedule]; next[i] = v; setF({ ...f, custom: next }); };
  const datesBad = schedule.some((d, i) => !d || (i > 0 && d <= schedule[i - 1]));
  const save = () => run(async () => {
    const [mk, mv] = String(f.method || '').split(':');
    await api(`/crm/clients/${leadId}/enrollment`, { body: { program: f.program, term_months: term, first_deposit_date: schedule[0], monthly_deposit_minor: amountsList[0] || dep, fee_bp: Math.round(Number(f.fee_pct) * 100), debt_ids: f.debt_ids,
      include_in_budget: f.include_in_budget, ...(f.plan_key ? { plan_key: f.plan_key } : {}), ...(f.custodial ? { custodial_account: f.custodial } : {}), ...(f.custom ? { custom_dates: f.custom } : {}),
      ...(customAmounts ? { custom_amounts: amountsList } : {}), ...(f.fields && Object.values(f.fields).some((v) => String(v).trim()) ? { custom: f.fields } : {}), ...(mk === 'card' ? { payment_card_id: mv } : mk === 'bank' ? { payment_bank_id: mv } : {}),
      ...(fits ? {} : { affordability_override_reason: f.override.trim() }) } });
    setF(null);
  }, 'Enrollment plan saved');
  const act = (a: string, past: string, body: any = {}) => run(() => api(`/crm/enrollments/${e.id}/${a}`, { body }), `Enrollment ${past}`);
  const snapshot = (debt: number, fee: number, cur: number, d: number, n: number) => <div className="ba-metrics snapshot">
    <div><small>Total Debt</small><b>{money(debt)}</b></div><div><small>Total Fees (est.)</small><b>{money(fee)}</b></div><div><small>Total Current Payments</small><b>{money(cur)}</b></div>
    <div><small>Monthly Payment</small><b>{money(d)}</b></div><div><small>Payment Frequency</small><b>Monthly</b></div><div><small>Total Program Cost</small><b>{money(d * n)}</b></div></div>;

  if (open) {
    const deps = file.deposits as any[];
    return <div className="slf-pane">{customizeBar}
      <div className="row between wrap"><div><h4>{e.plan_name ?? PROGRAM_TITLE[e.program]} <Badge tone={e.status === 'active' ? 'ok' : e.status === 'paused' ? 'warn' : 'muted'}>{e.status}</Badge></h4>
        <p className="muted small">{label(e.program)} · {e.term_months} payments · fee {(e.fee_bp / 100).toFixed(2)}%{e.program === 'student_loan' ? '' : ' of each settled debt'}{e.custodial_account ? ` · custodial account ${e.custodial_account}` : ''}{e.include_in_budget ? ' · included in budget' : ''}{e.custom_dates ? ' · custom dates' : ''}</p></div>
        {!ro && <div className="row wrap">
          <button className="btn btn-gold" onClick={() => setEditPlan({ plan_key: e.plan_key ?? '', plan_name: e.plan_name ?? '', program: e.program, fee_pct: (e.fee_bp / 100).toString(), custodial: e.custodial_account ?? '', include_in_budget: !!e.include_in_budget })}>Edit plan</button>
          <button className="btn btn-gold" onClick={() => setSchedOpen(true)}>Change dates &amp; amounts</button>
          {e.status === 'draft' && <button className="btn btn-gold" onClick={() => act('activate', 'activated')}>Activate</button>}
          {e.status === 'active' && <button className="btn" onClick={() => act('pause', 'paused')}>Pause</button>}
          {e.status === 'paused' && <button className="btn" onClick={() => act('resume', 'resumed')}>Resume</button>}
          <input aria-label="Cancellation reason" placeholder="Cancellation reason" value={reason} onChange={(x) => setReason(x.target.value)} />
          <button className="btn btn-warn" disabled={reason.trim().length < 3} onClick={() => act('cancel', 'cancelled', { reason: reason.trim() })}>Cancel enrollment</button></div>}
      </div>
      {(() => { // 3D progress: payments cleared, and the amounts cleared / scheduled / returned
        const n = deps.length || 1; const cleared = deps.filter((x) => x.status === 'cleared');
        const sum = (s: string) => Math.round(deps.filter((x) => x.status === s).reduce((a, x) => a + Number(x.amount_minor), 0) / 100);
        return <div className="esign-progress enroll-3d">
          <Ring3D pct={(cleared.length / n) * 100} label={`${cleared.length} of ${deps.length} paid`} tone={e.status === 'active' ? 'ok' : e.status === 'paused' ? 'warn' : 'gold'} />
          <div style={{ flex: 1, minWidth: 240 }}><Chart3DView title="Payments" height={150} data={[{ label: 'Cleared $', value: sum('cleared'), color: 'ok' }, { label: 'Scheduled $', value: sum('scheduled'), color: 'cyan' }, { label: 'Returned $', value: sum('returned'), color: 'bad' }, { label: 'Skipped $', value: sum('skipped'), color: 'warn' }]} /></div>
        </div>; })()}
      {editPlan && <div className="note"><h4>Edit plan</h4><div className="form-grid">
        <Field label={T('base_plan', 'Select a base plan')}><select aria-label="Base plan for this enrollment" value={editPlan.plan_key} onChange={(x) => { const p = plans.find((y) => y.key === x.target.value);
          setEditPlan({ ...editPlan, plan_key: x.target.value, ...(p ? { plan_name: p.name, program: p.program, fee_pct: String(p.fee_pct) } : {}) }); }}><option value="">— none —</option>
          {Object.entries(PROGRAM_TITLE).map(([prog, title]) => { const ps = plans.filter((p) => p.program === prog); return ps.length ? <optgroup key={prog} label={title}>{ps.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}</optgroup> : null; })}</select></Field>
        <Field label="Plan name"><input aria-label="Plan name" maxLength={120} value={editPlan.plan_name} onChange={(x) => setEditPlan({ ...editPlan, plan_name: x.target.value })} /></Field>
        <Field label="Program"><select aria-label="Program of this enrollment" value={editPlan.program} onChange={(x) => setEditPlan({ ...editPlan, program: x.target.value })}>{Object.entries(PROGRAM_TITLE).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
        <Field label={T('fee', 'Fee %')}><input aria-label="Fee percent of this enrollment" inputMode="decimal" value={editPlan.fee_pct} onChange={(x) => setEditPlan({ ...editPlan, fee_pct: x.target.value })} /></Field>
        <Field label={T('custodial', 'Custodial account')}><select aria-label="Custodial account of this enrollment" value={editPlan.custodial} onChange={(x) => setEditPlan({ ...editPlan, custodial: x.target.value })}><option value="">—</option>
          {[...new Set([...custodials, ...(editPlan.custodial ? [editPlan.custodial] : [])])].map((c) => <option key={c}>{c}</option>)}</select></Field>
        <label className="check"><input type="checkbox" checked={editPlan.include_in_budget} onChange={(x) => setEditPlan({ ...editPlan, include_in_budget: x.target.checked })} /> Include in budget</label>
      </div>
      <p className="small muted">The number of payments, their dates and amounts change in “Change dates &amp; amounts”.</p>
      {!(Number(editPlan.fee_pct) >= 0 && Number(editPlan.fee_pct) <= 35) && <p className="bad-text small">Fee %: enter a number from 0 to 35.</p>}
      <div className="row"><button className="btn btn-gold" disabled={!(Number(editPlan.fee_pct) >= 0 && Number(editPlan.fee_pct) <= 35)} onClick={() => run(async () => {
        const changed = editPlan.plan_key !== (e.plan_key ?? '');
        await api(`/crm/enrollments/${e.id}`, { method: 'PATCH', body: { ...(changed ? { plan_key: editPlan.plan_key || null } : {}), plan_name: editPlan.plan_name.trim() || null, program: editPlan.program,
          fee_bp: Math.round(Number(editPlan.fee_pct) * 100), custodial_account: editPlan.custodial || null, include_in_budget: editPlan.include_in_budget } });
        setEditPlan(null);
      }, 'Enrollment plan updated')}>Save plan</button><button className="btn btn-ghost" onClick={() => setEditPlan(null)}>Cancel</button></div></div>}
      {snapshot(Number(e.enrolled_debt_minor), Math.round(Number(e.enrolled_debt_minor) * e.fee_bp / 10000), file.debts.filter((d: any) => ENROLLED.includes(d.status)).reduce((s: number, d: any) => s + Number(d.monthly_payment_minor ?? 0), 0), Number(e.monthly_deposit_minor), e.term_months)}
      <div className="ba-metrics"><div><small>Saved (cleared)</small><b>{money(file.savings.cleared_minor)}</b></div><div><small>Still scheduled</small><b>{money(file.savings.scheduled_minor)}</b></div>
        <div><small>Committed to settlements</small><b>{money(file.savings.committed_minor)}</b></div><div><small>Fees earned</small><b>{money(file.savings.fees_earned_minor)}</b></div></div>
      <div className="row wrap pay-method"><b>{T('payment_method', 'Payment method')}</b>
        <select aria-label="Payment method" disabled={ro} value={e.payment_card_id ? `card:${e.payment_card_id}` : e.payment_bank_id ? `bank:${e.payment_bank_id}` : ''}
          onChange={(x) => { const [k, v] = x.target.value.split(':'); run(() => api(`/crm/enrollments/${e.id}/payment-method`, { method: 'PUT', body: k === 'card' ? { card_id: v } : k === 'bank' ? { bank_id: v } : { card_id: null } }), 'Payment method changed'); }}>
          <option value="">— choose the card or bank account —</option>
          {(cards.data ?? []).map((c: any) => <option key={c.id} value={`card:${c.id}`}>{c.brand === 'amex' ? 'American Express' : c.brand[0].toUpperCase() + c.brand.slice(1)} {c.funding} ••••{c.last4} · exp {String(c.exp_month).padStart(2, '0')}/{String(c.exp_year).slice(-2)}</option>)}
          {(banks.data ?? []).map((a: any) => <option key={a.id} value={`bank:${a.id}`}>{a.bank_name} {a.account_type} ••••{a.account_last4}</option>)}
        </select>
        <small className="muted">New card? Add it on the Credit Cards tab (or Bank Accounts), then choose it here.</small></div>
      {efields.length > 0 && <div className="form-grid">{efields.map((c) => <Field key={c.key} label={c.label}>
        {ro ? <span>{e.custom?.[c.key] ?? '—'}</span> : <input key={`${e.id}:${e.custom?.[c.key] ?? ''}`} aria-label={c.label} maxLength={500} defaultValue={e.custom?.[c.key] ?? ''}
          onBlur={(x) => saveEField(c.key, x.target.value)} onKeyDown={(x) => { if (x.key === 'Enter') (x.target as HTMLInputElement).blur(); }} />}</Field>)}</div>}
      {(() => { // every account on the file; the enrolled ones are ticked (tick / untick, then Save enrolled accounts)
        const all = file.debts.filter((d: any) => d.status !== 'withdrawn');
        const isIn = (d: any) => ENROLLED.includes(d.status);
        const sel: Set<string> = acct ?? new Set(all.filter(isIn).map((d: any) => d.id));
        const lockedIn = (d: any) => ['in_negotiation', 'settled'].includes(d.status);
        const canPick = (d: any) => !ro && (d.status === 'pending_review' || d.status === 'enrolled') ;
        const toggle = (id: string, on: boolean) => { const n = new Set(sel); if (on) n.add(id); else n.delete(id); setAcct(n); };
        const total = all.filter((d: any) => sel.has(d.id)).reduce((s: number, d: any) => s + Number(d.enrolled_balance_minor ?? d.current_balance_minor), 0);
        return <>
          <h4>{T('enrolled_accounts', 'Enrolled Accounts')} <small className="muted">({all.filter((d: any) => sel.has(d.id)).length} of {all.length} · {money(total)})</small></h4>
          {editAcct && (String(editAcct.kind).startsWith('student_loan')
            ? <LoanEditor key={editAcct.id} leadId={leadId} loan={editAcct} run={run} onDone={() => setEditAcct(null)} />
            : <DebtForm key={editAcct.id} init={{ ...formOf(editAcct, editAcct.kind), id: editAcct.id }} layout={debtLayout} onCancel={() => setEditAcct(null)}
                onSave={(body) => run(async () => { await api(`/crm/debts/${editAcct.id}`, { method: 'PATCH', body }); setEditAcct(null); }, 'Account updated')} />)}
          {all.length === 0 ? <p className="muted small">No accounts on this file.</p> : <div className="table-scroll"><table className="table compact"><thead><tr><th /><th>Creditor</th>
              {lc.cols.map((c) => <th key={c.key} className={lc.num(c.key) ? 'num' : ''}>{c.label}</th>)}
              <th className="num">Current Debt Amount</th><th className="num">Current Payment</th><th>Whose Debt</th><th>Status</th>{!ro && <th />}</tr></thead>
            <tbody>{all.map((d: any) => <tr key={d.id} className={sel.has(d.id) ? '' : 'muted'}>
              <td><input type="checkbox" aria-label={`Enroll ${d.creditor_name}`} checked={sel.has(d.id)} disabled={!canPick(d) || lockedIn(d)} onChange={(x) => toggle(d.id, x.target.checked)} /></td>
              <td>{d.creditor_name}</td>
              {lc.cols.map((c) => <td key={c.key} className={lc.num(c.key) ? 'num' : ''}>{c.key === 'type' && !String(d.kind).startsWith('student_loan') ? label(d.kind) : lc.cell(c.key, d)}</td>)}
              <td className="num">{money(Number(d.current_balance_minor))}</td>
              <td className="num">{d.monthly_payment_minor != null ? money(Number(d.monthly_payment_minor)) : '—'}</td><td>{WHOSE[d.whose_debt] ?? 'Applicant'}</td><td><Badge tone={debtTone(d.status)}>{label(d.status)}</Badge></td>
              {!ro && <td>{d.status !== 'settled' && <button className="btn sm btn-ghost" aria-label={`Edit ${d.creditor_name}`} onClick={() => setEditAcct(d)}>Edit</button>}</td>}</tr>)}</tbody></table></div>}
          {acct && <div className="row"><button className="btn btn-gold" onClick={() => run(async () => { await api(`/crm/enrollments/${e.id}/debts`, { method: 'PUT', body: { debt_ids: [...sel] } }); setAcct(null); }, 'Enrolled accounts updated')}>Save enrolled accounts</button>
            <button className="btn btn-ghost" onClick={() => setAcct(null)}>Cancel</button></div>}
        </>; })()}
      <h4>{T('payment_schedule', 'Payment Schedule')}</h4>
      <table className="table compact"><thead><tr><th>#</th><th>Date</th><th className="num">Amount</th><th>Status</th>{can('finance.post') && e.status === 'active' && <th>Record</th>}</tr></thead>
        <tbody>{deps.map((x) => <tr key={x.id}><td>{x.seq}</td><td>{usDate(x.due_date)}</td><td className="num">{money(Number(x.amount_minor))}</td>
          <td><Badge tone={x.status === 'cleared' ? 'ok' : x.status === 'returned' ? 'bad' : 'muted'}>{x.status}</Badge>
            {!ro && ['cleared', 'returned', 'skipped'].includes(x.status) && <button className="btn sm btn-ghost" title="Set back to scheduled to change its date or amount, or remove it" onClick={() => {
              const why = window.prompt(`Undo payment #${x.seq} (${x.status})? It goes back to scheduled.

Reason (kept on the client's timeline):`)?.trim();
              if (why && why.length >= 3) run(() => api(`/crm/deposits/${x.id}/reopen`, { body: { reason: why } }), 'Payment set back to scheduled');
            }}>Undo</button>}</td>
          {can('finance.post') && e.status === 'active' && <td>{x.status === 'scheduled' && <span className="row">{(['cleared', 'returned', 'skipped'] as const).map((s) => <button key={s} className="btn sm btn-ghost" onClick={() => run(() => api(`/crm/deposits/${x.id}/status`, { body: { status: s } }), `Payment #${x.seq} ${s}`)}>{s}</button>)}</span>}</td>}</tr>)}</tbody></table>
      {schedOpen && <ScheduleEditor deps={deps} onClose={() => setSchedOpen(false)}
        onReopen={async (depId, why) => { let ok = false; await run(async () => { await api(`/crm/deposits/${depId}/reopen`, { body: { reason: why } }); ok = true; }, 'Payment set back to scheduled'); return ok; }}
        onSave={(b) => run(async () => { await api(`/crm/enrollments/${e.id}/dates`, { method: 'PATCH', body: b }); setSchedOpen(false); }, 'Payment schedule updated')}
        onReschedule={(b) => run(async () => { await api(`/crm/enrollments/${e.id}/reschedule`, { body: b }); setSchedOpen(false); }, 'Payments rescheduled')} />}
      {datesOpen && <DatesDialog title={`Edit Custom Payment Dates: ${file.client.first_name} ${file.client.last_name}`} dates={deps.map((x) => d10(x.due_date))} locked={deps.map((x) => x.status !== 'scheduled')}
        onClose={() => setDatesOpen(false)} onSave={(dates) => run(async () => { await api(`/crm/enrollments/${e.id}/dates`, { method: 'PATCH', body: { dates: deps.map((x, i) => ({ seq: x.seq, due_date: dates[i] })).filter((_, i) => deps[i].status === 'scheduled') } }); setDatesOpen(false); }, 'Payment dates updated')} />}
    </div>;
  }
  return <div className="slf-pane enrollment-plan">{customizeBar}
    {e && <p className="muted">Previous enrollment {label(e.status)}{e.cancel_reason ? ` — ${e.cancel_reason}` : ''}.</p>}
    {!f && (eligible.length === 0 && defProgram !== 'student_loan' ? <><Empty>Add the client's debts first; a debt-settlement enrollment uses debts that are pending review.</Empty>{!ro && <button className="btn" onClick={start}>New Enrollment Plan anyway (student loan service plan)</button>}</>
      : !ro && <button className="btn btn-gold" onClick={start}>New Enrollment Plan</button>)}
    {f && <>
      <div className="row between wrap"><div><h4>{file.client.first_name} {file.client.last_name}{file.client.state ? ` — ${file.client.state}` : ''}</h4>
        <p className={available >= 0 ? 'ok-text small' : 'bad-text small'}>Available Monthly: {money(available)} / mo.{file.budget.items.length === 0 ? ' (no budget on file)' : ''}</p></div>
        <h4>{PROGRAM_TITLE[f.program]} Enrollment Plan</h4></div>
      <div className="ep-grid">
        <div className="stack">
          <Field label={T('base_plan', 'Select a base plan')} hint={plans.length ? undefined : can('designer.write') ? 'No plans yet — add them with ⚙ Base plans above.' : 'No plans yet — ask the administrator to add them.'}><select aria-label="Base plan" value={f.plan_key} onChange={(x) => pickPlan(x.target.value)}><option value="">— select plan —</option>
            {Object.entries(PROGRAM_TITLE).map(([prog, title]) => { const ps = plans.filter((p) => p.program === prog); return ps.length ? <optgroup key={prog} label={title}>{ps.map((p) => <option key={p.key} value={p.key}>{p.name}{p.term_months === 1 ? ' (paid in full)' : ` (${p.term_months} payments)`}</option>)}</optgroup> : null; })}</select></Field>
          {!f.plan_key && <Field label="Program"><select aria-label="Program" value={f.program} onChange={(x) => setF({ ...f, program: x.target.value })}>{Object.entries(PROGRAM_TITLE).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>}
          <div className="form-grid">
            <Field label={T('number_of_payments', 'Number of payments')}><select aria-label="Number of payments" value={f.term} onChange={(x) => setF({ ...f, term: x.target.value, custom: null })}>
              {Array.from({ length: Math.max(24, Number(f.term) || 0) }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n === 1 ? '1 — paid in full (one payment)' : `${n} monthly payments`}</option>)}</select></Field>
            <Field label={T('fee', 'Fee %')} hint={student ? undefined : 'Of each settled debt'}><input aria-label="Fee percent" inputMode="decimal" value={f.fee_pct} onChange={(x) => setF({ ...f, fee_pct: x.target.value })} /></Field>
          </div>
          <label className="check"><input type="checkbox" checked={f.include_in_budget} onChange={(x) => setF({ ...f, include_in_budget: x.target.checked })} /> Include in budget</label>
          <Field label={T('first_date', 'Recurring start date')} hint="Today or any later date; change single payments in the schedule"><input aria-label="Recurring start date" type="date" value={f.custom ? f.custom[0] : f.start} disabled={!!f.custom} onChange={(x) => setF({ ...f, start: x.target.value })} /></Field>
          <div className="row"><button className="btn sm" disabled={!term || term > 84 || !schedule.length} onClick={() => setDatesOpen(true)}>Custom Dates</button>{f.custom && <button className="btn-link" onClick={() => setF({ ...f, custom: null })}>Use monthly dates</button>}</div>
          <Field label={term === 1 ? 'Amount (paid in full)' : T('monthly_payment', 'Monthly payment')} hint={suggest ? `Suggested ${money(suggest)} (debt + estimated fees ÷ payments)` : undefined}><input aria-label="Monthly payment" inputMode="decimal" placeholder="0.00" value={f.deposit} onChange={(x) => setF({ ...f, deposit: x.target.value })} /></Field>
          {suggest > 0 && <button className="btn-link" onClick={() => setF({ ...f, deposit: (suggest / 100).toFixed(2) })}>Use suggested payment</button>}
          <Field label={T('custodial', 'Custodial account')} hint={custodials.length ? undefined : 'Add custodial accounts in System Designer → Enrollment Plans.'}><select aria-label="Custodial account" value={f.custodial} onChange={(x) => setF({ ...f, custodial: x.target.value })}><option value="">—</option>{custodials.map((c) => <option key={c}>{c}</option>)}</select></Field>
          <Field label={T('payment_method', 'Payment method')} hint="The card or bank account the payments are charged to. New one? Add it on the Credit Cards or Bank Accounts tab.">
            <select aria-label="Payment method for the new plan" value={f.method} onChange={(x) => setF({ ...f, method: x.target.value })}>
              <option value="">— choose the card or bank account —</option>
              {(cards.data ?? []).map((c: any) => <option key={c.id} value={`card:${c.id}`}>{c.brand === 'amex' ? 'American Express' : c.brand[0].toUpperCase() + c.brand.slice(1)} {c.funding} ••••{c.last4} · exp {String(c.exp_month).padStart(2, '0')}/{String(c.exp_year).slice(-2)}</option>)}
              {(banks.data ?? []).map((a: any) => <option key={a.id} value={`bank:${a.id}`}>{a.bank_name} {a.account_type} ••••{a.account_last4}</option>)}
            </select></Field>
          {efields.map((c) => <Field key={c.key} label={c.label}><input aria-label={c.label} maxLength={500} value={f.fields?.[c.key] ?? ''} onChange={(x) => setF({ ...f, fields: { ...(f.fields ?? {}), [c.key]: x.target.value } })} /></Field>)}
        </div>
        <div className="stack">
          <h4>{T('program_snapshot', 'Program Snapshot')}</h4>{snapshot(totalDebt, fees, currentPay, dep || 0, term)}
          <h4>{T('choose_debts', 'Choose Debts To Enroll')}{student && <small className="muted"> (optional for a student loan service plan)</small>}</h4>
          {eligible.length === 0 ? <p className="muted small">No debts pending review on this file.</p> : <table className="table compact"><thead><tr><th><input type="checkbox" aria-label="Select all debts" checked={f.debt_ids.length === eligible.length} onChange={(x) => setF({ ...f, debt_ids: x.target.checked ? eligible.map((d: any) => d.id) : [] })} /></th><th>Creditor</th><th>Type</th><th className="num">Current Debt Amount</th><th className="num">Current Payment</th><th>Whose Debt</th></tr></thead>
            <tbody>{eligible.map((d: any) => <tr key={d.id}><td><input type="checkbox" aria-label={`Enroll ${d.creditor_name}`} checked={f.debt_ids.includes(d.id)} onChange={(x) => setF({ ...f, debt_ids: x.target.checked ? [...f.debt_ids, d.id] : f.debt_ids.filter((i: string) => i !== d.id) })} /></td>
              <td>{d.creditor_name}</td><td>{label(d.kind)}</td><td className="num">{money(Number(d.current_balance_minor))}</td><td className="num">{d.monthly_payment_minor != null ? money(Number(d.monthly_payment_minor)) : '—'}</td><td>{WHOSE[d.whose_debt] ?? 'Applicant'}</td></tr>)}</tbody></table>}
          <h4>{T('payment_schedule', 'Payment Schedule')}</h4>
          {schedule.length ? <><p className="muted small">Change any payment's date or amount right here; the monthly payment fills the rows you leave alone.</p>
            <table className="table compact ep-schedule"><thead><tr><th>#</th><th>Date</th><th className="num">Payment</th></tr></thead><tbody>{schedule.map((d, i) => <tr key={i}><td>{i + 1}</td>
              <td><input type="date" aria-label={`Payment ${i + 1} date`} value={d} onChange={(x) => setRowDate(i, x.target.value)} /></td>
              <td className="num"><input aria-label={`Payment ${i + 1} amount`} inputMode="decimal" placeholder={dep > 0 ? (dep / 100).toFixed(2) : '0.00'} value={f.amounts?.[i] ?? ''} onChange={(x) => setF({ ...f, amounts: { ...f.amounts, [i]: x.target.value } })} style={{ width: 110 }} /></td></tr>)}</tbody></table>
            {datesBad && <p className="bad-text small">Dates must be in order, one payment per day.</p>}
            <p className="small"><b>Total: {money(amountsList.reduce((s, a) => s + (a > 0 ? a : 0), 0))}</b></p></>
            : <p className="muted small">Choose the number of payments and the first payment date.</p>}
        </div>
      </div>
      {dep > 0 && !student && <p className={fits ? 'ok-text' : 'bad-text'}>{file.budget.items.length === 0 ? 'No budget on file — complete Budget Analysis, or give an override reason.' : fits ? `Fits the budget: ${money(dep)} of ${money(available)} available monthly.` : `Exceeds the ${money(available)} available monthly.`}</p>}
      {dep > 0 && !fits && <Field label="Affordability override reason (audited)"><input value={f.override} onChange={(x) => setF({ ...f, override: x.target.value })} /></Field>}
      <div className="row"><button className="btn btn-gold" disabled={(!student && !f.debt_ids.length) || !(dep > 0) || amountsBad || datesBad || term < 1 || term > 84 || !schedule.length || (!fits && f.override.trim().length < 10)} onClick={save}>Save Enrollment Plan</button><button className="btn btn-ghost" onClick={() => setF(null)}>Cancel</button></div>
      {!(dep > 0) && <p className="muted small">Enter the monthly payment (or the amount, when paid in full) to save.</p>}
      {datesOpen && <DatesDialog title={`Edit Custom Payment Dates: ${file.client.first_name} ${file.client.last_name}`} dates={schedule} onClose={() => setDatesOpen(false)} onSave={(d) => { setF({ ...f, custom: d }); setDatesOpen(false); }} />}
    </>}
  </div>;
}

// ───────────── Student Loan Programs ─────────────
const PROG_FIELDS: [string, string][] = [['months', 'Months in repayment'], ['initial_payment_minor', 'Initial monthly payment'], ['final_payment_minor', 'Final monthly payment'],
  ['total_paid_minor', 'Total principal and interest'], ['interest_minor', 'Interest'], ['forgiven_minor', 'Amount forgiven']];
function ProgramForm({ init, onSave, onCancel }: { init: any; onSave: (b: any) => void; onCancel: () => void }) {
  const [f, setF] = useState<any>(init);
  const body = () => ({ name: f.name.trim(), months: Number(f.months), ...Object.fromEntries(PROG_FIELDS.filter(([k]) => k !== 'months').map(([k]) => [k, toMinor(f[k]) || 0])), notes: f.notes?.trim() || null });
  const ok = f.name.trim().length >= 2 && Number(f.months) >= 1 && Number(f.months) <= 600 && PROG_FIELDS.every(([k]) => k === 'months' || !Number.isNaN(toMinor(f[k])));
  return <div className="note"><div className="form-grid">
    <Field label="Repayment plan *"><input aria-label="Repayment plan name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Repayment Assistance Plan (RAP)" /></Field>
    {PROG_FIELDS.map(([k, l]) => <Field key={k} label={k === 'months' ? `${l} *` : `${l} ($)`}><input aria-label={l} inputMode={k === 'months' ? 'numeric' : 'decimal'} value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>)}
    <Field label="Source / notes"><input aria-label="Notes" value={f.notes ?? ''} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="e.g. StudentAid.gov Loan Simulator, 2026-12-06" /></Field>
  </div><div className="row"><button className="btn btn-gold" disabled={!ok} onClick={() => onSave(body())}>Save program</button><button className="btn btn-ghost" onClick={onCancel}>Cancel</button></div></div>;
}

const TAX_FILING: [string, string][] = [['single', 'Single'], ['married_joint', 'Married Filing Jointly'], ['married_separate', 'Married Filing Separately'], ['head_of_household', 'Head of Household'],
  ['qualifying_surviving_spouse', 'Qualifying Surviving Spouse'], ['not_filed', 'Did Not File']];
const STATES = ['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'PR', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY'];

/** Student Loan Calculator: how the client files taxes, household and spouse figures, and the NSLDS loan file. Saving
 *  stores the facts on the client record (Agreement Info) and recalculates the programs. */
function LoanCalculator({ leadId, run, onCalculated }: { leadId: string; run: Run; onCalculated: (r: any) => void }) {
  const { can } = useApp(); const ro = !can('crm.write');
  const si = useLoad(() => api(`/crm/clients/${leadId}/service-info`), [leadId]);
  const [f, setF] = useState<any>(null); const [nslds, setNslds] = useState<{ text: string; loans: any[]; pick: string[] } | null>(null); const [msg, setMsg] = useState('');
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (si.data && !dirty) setF({ annual_income: dollars(si.data.annual_income_minor), tax_filing_status: si.data.tax_filing_status ?? '', spouse_agi: dollars(si.data.spouse_agi_minor),
    family_size: si.data.family_size ?? '', spouse_federal_debt: dollars(si.data.spouse_federal_debt_minor), residence_state: si.data.residence_state ?? '' }); }, [si.data, dirty]);
  if (!f) return null;
  const joint = f.tax_filing_status === 'married_joint';
  const set = (k: string) => (e: any) => { setF({ ...f, [k]: e.target.value }); setDirty(true); };
  const amt = (k: string) => (String(f[k]).trim() === '' ? null : toMinor(f[k]));
  const bad = ['annual_income', 'spouse_agi', 'spouse_federal_debt'].some((k) => Number.isNaN(amt(k)));
  const calculate = () => run(async () => {
    const out = await api(`/crm/clients/${leadId}/service-info`, { method: 'PUT', body: { annual_income_minor: amt('annual_income'), tax_filing_status: f.tax_filing_status || null, spouse_agi_minor: amt('spouse_agi'),
      family_size: f.family_size === '' ? null : Number(f.family_size), spouse_federal_debt_minor: amt('spouse_federal_debt'), residence_state: f.residence_state || null } });
    si.setData(out); setDirty(false);
    onCalculated(await api(`/crm/clients/${leadId}/loan-programs/calculate`, { body: {} }));
  }, 'Calculated and saved');
  const readFile = (file?: File) => { if (!file) return; setMsg('');
    if (file.size > 3_000_000) { setMsg('The file is too large for an NSLDS aid file.'); return; }
    file.text().then((text) => run(async () => { const r = await api(`/crm/clients/${leadId}/nslds`, { body: { text, dry_run: true } }); setNslds({ text, loans: r.loans, pick: r.loans.filter((l: any) => l.open).map((l: any) => l.ref) }); })); };
  const importLoans = () => run(async () => {
    const r = await api(`/crm/clients/${leadId}/nslds`, { body: { text: nslds!.text, refs: nslds!.pick } });
    setNslds(null); setMsg(`${r.added} loan(s) added and ${r.updated} refreshed on the Loans tab.`);
  }, 'Loans imported from the NSLDS file');
  const field = (k: string, l: string, props: any = {}) => <Field label={l}><input aria-label={l} disabled={ro} value={f[k]} onChange={set(k)} {...props} /></Field>;
  return <section className="note slc" aria-label="Student Loan Calculator">
    <div className="row between wrap"><h4>Student Loan Calculator</h4>
      <span className="row wrap small"><a href="https://studentaid.gov/" target="_blank" rel="noreferrer">FSA (StudentAid.gov)</a>
        <a href="https://studentaid.gov/loan-simulator/" target="_blank" rel="noreferrer">Federal Loan Simulator</a>
        <a href="https://studentaid.gov/fsa-id/create-account/launch" target="_blank" rel="noreferrer">Create FSA ID (client)</a></span></div>
    <p className="slc-warning" role="note"><b>Warning:</b> the enrolling agent cannot create the FSA account for the client. Only the client can create the FSA account; talking the client through FSA setup by phone is acceptable. Record the FSA username and password in Agreement Info once the client has signed the Limited Power of Attorney.</p>
    <div className="slc-grid">
      <div className="form-grid">
        {field('annual_income', 'Annual Adjusted Gross Income ($)', { inputMode: 'decimal' })}
        <Field label="Tax filing status"><select aria-label="Tax filing status" disabled={ro} value={f.tax_filing_status} onChange={set('tax_filing_status')}><option value="">— select —</option>{TAX_FILING.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
        {field('spouse_agi', 'Annual Adjusted Gross Income — Spouse ($)', { inputMode: 'decimal', placeholder: joint ? '' : 'married filing jointly only' })}
        {field('family_size', 'Family Size', { type: 'number', min: 1, max: 30 })}
        {field('spouse_federal_debt', 'Spouse Indebtedness Amount ($)', { inputMode: 'decimal', placeholder: joint ? 'spouse\'s federal student loans' : 'married filing jointly only' })}
        <Field label="State of Residence"><select aria-label="State of residence" disabled={ro} value={f.residence_state} onChange={set('residence_state')}><option value="">Client's address state</option>{STATES.map((x) => <option key={x}>{x}</option>)}</select></Field>
      </div>
      <div className="slc-side">
        <Field label="Upload NSLDS Loan File" hint="The text file the client downloads from StudentAid.gov → My Aid Data. Only the loans are read; the file is not kept.">
          <input type="file" accept=".txt,text/plain" aria-label="Upload NSLDS loan file" disabled={ro} onChange={(e) => { readFile(e.target.files?.[0]); e.target.value = ''; }} /></Field>
        <small className="muted">Name, phone, email, SSN and date of birth come from the client profile.</small>
      </div>
    </div>
    {nslds && <div className="note"><b>{nslds.loans.length} loan(s) found in the file</b>
      <div className="table-scroll"><table className="table compact"><thead><tr><th /><th>Loan</th><th>Servicer</th><th className="num">Principal</th><th className="num">Interest</th><th className="num">Rate</th><th>Status</th><th /></tr></thead>
        <tbody>{nslds.loans.map((l) => <tr key={l.ref}><td><input type="checkbox" aria-label={`Import ${l.type}`} checked={nslds.pick.includes(l.ref)} onChange={(e) => setNslds({ ...nslds, pick: e.target.checked ? [...nslds.pick, l.ref] : nslds.pick.filter((x) => x !== l.ref) })} /></td>
          <td>{l.type}{l.loan_date && <><br /><small className="muted">{l.loan_date}{l.school ? ` · ${l.school}` : ''}</small></>}</td><td>{l.servicer ?? '—'}</td>
          <td className="num">{money(l.principal_minor)}</td><td className="num">{money(l.interest_minor)}</td><td className="num">{l.apr_bp != null ? `${(l.apr_bp / 100).toFixed(2)}%` : '—'}</td>
          <td>{l.status ?? '—'}{!l.open && <> <Badge tone="muted">closed</Badge></>}</td><td>{l.on_file && <Badge tone="cyan">on file — refresh</Badge>}</td></tr>)}</tbody></table></div>
      <div className="row"><button className="btn btn-gold" disabled={!nslds.pick.length} onClick={importLoans}>Add {nslds.pick.length} loan(s) to the Loans tab</button><button className="btn btn-ghost" onClick={() => setNslds(null)}>Cancel</button></div></div>}
    {msg && <p className="ok-text small" role="status">{msg}</p>}
    {bad && <p className="bad-text small">Enter amounts like 45000.00.</p>}
    {!ro && <div className="row"><button className="btn btn-gold" disabled={bad} onClick={calculate}>Calculate &amp; Save</button></div>}
  </section>;
}

/** Loan Programs table columns (the super admin renames, reorders and hides them for everyone: ⚙ Customize). */
const LP_COLS: ColDef[] = [{ key: 'active', label: 'Active' }, { key: 'plan', label: 'Repayment Plans' }, { key: 'months', label: 'Months in Repayment' },
  { key: 'initial', label: 'Initial Monthly Payments' }, { key: 'final', label: 'Final Monthly Payments' }, { key: 'total', label: 'Total Prin and Int' },
  { key: 'interest', label: 'Interest' }, { key: 'forgiven', label: 'Amount Forgiven' }];
export function LoanPrograms({ leadId, run, refreshKey, debts }: { leadId: string; run: Run; refreshKey?: number; debts?: any[] }) {
  const { can } = useApp(); const ro = !can('crm.write');
  const d = useLoad(() => api(`/crm/clients/${leadId}/loan-programs`), [leadId, refreshKey]);
  const [calc, setCalc] = useState<any>(null); const [editing, setEditing] = useState<any>(null);
  const grid = useGrid('loan_programs'); const [customize, setCustomize] = useState(false);
  const programs: any[] = calc?.programs ?? d.data?.programs ?? [];
  const assumptions = calc?.assumptions ?? programs.find((p) => p.source === 'calculated')?.assumptions;
  const retrieve = () => run(async () => { setCalc(await api(`/crm/clients/${leadId}/loan-programs/calculate`, { body: {} })); }, 'Loan programs calculated');
  const reload = () => { setCalc(null); d.reload(); };
  const save = (b: any) => run(async () => {
    if (editing.id) await api(`/crm/loan-programs/${editing.id}`, { method: 'PATCH', body: b }); else await api(`/crm/clients/${leadId}/loan-programs`, { body: b });
    setEditing(null); reload();
  }, 'Program saved');
  const cols = arrangeColumns(LP_COLS, grid.doc).filter((c) => c.shown);
  const cellOf = (k: string, p: any) => ({ months: p.months, initial: money(Number(p.initial_payment_minor)), final: money(Number(p.final_payment_minor)), total: money(Number(p.total_paid_minor)),
    interest: money(Number(p.interest_minor)), forgiven: money(Number(p.forgiven_minor)) } as Record<string, any>)[k];
  return <div className="slf-pane loan-programs">
    <div className="row between wrap"><h4 className="lp-title">{gridTitle(grid.doc, 'heading', 'Student Loan Programs')}</h4>
      <span className="row">{!ro && <><button className="btn sm btn-gold" onClick={retrieve}>Retrieve Loans and Programs</button>
        <button className="btn sm" onClick={() => setEditing({ name: '', months: '', initial_payment_minor: '', final_payment_minor: '', total_paid_minor: '', interest_minor: '', forgiven_minor: '', notes: '' })}>Manually Add Program</button></>}
        {can('designer.write') && <button className="btn sm btn-ghost" onClick={() => setCustomize(true)}>⚙ Customize</button>}</span></div>
    {customize && <GridEditor gridKey="loan_programs" title="Loan Programs tab" defs={LP_COLS} doc={grid.doc} titles={[['heading', 'Student Loan Programs']]}
      onClose={() => setCustomize(false)} onSaved={() => { setCustomize(false); grid.reload(); }} />}
    {debts && <LoansOverview leadId={leadId} debts={debts} run={run} />}
    <LoanCalculator leadId={leadId} run={run} onCalculated={setCalc} />
    {editing && <ProgramForm key={editing.id ?? 'new'} init={editing} onSave={save} onCancel={() => setEditing(null)} />}
    {programs.length === 0 ? <Empty>No programs yet. Add the client's federal loans (Loans tab, with balance and interest rate) and the income and family size (Agreement Info), then Retrieve Loans and Programs.</Empty> :
      <div className="table-scroll"><table className="table compact"><thead><tr>{cols.map((c) => <th key={c.key} className={['active', 'plan'].includes(c.key) ? '' : 'num'}>{c.label}</th>)}{!ro && <th />}</tr></thead>
        <tbody>{programs.map((p) => <tr key={p.id} className={p.is_active ? 'lp-active' : ''}>
          {cols.map((c) => c.key === 'active' ? <td key={c.key}><input type="radio" name={`active-${leadId}`} aria-label={`Make ${p.name} the active program`} checked={!!p.is_active} disabled={ro}
            onChange={() => run(async () => { await api(`/crm/loan-programs/${p.id}/activate`, { body: {} }); reload(); }, `${p.name} is now the active program (agreement Section 2 updated)`)} /></td>
            : c.key === 'plan' ? <td key={c.key}>{p.name}{p.source === 'manual' && <> <Badge tone="muted">manual</Badge></>}{p.notes && <><br /><small className="muted">{p.notes}</small></>}</td>
            : <td key={c.key} className="num">{cellOf(c.key, p)}</td>)}
          {!ro && <td className="nowrap"><button className="btn sm btn-ghost" aria-label={`Edit ${p.name}`} onClick={() => setEditing({ id: p.id, name: p.name, months: String(p.months), notes: p.notes ?? '',
            ...Object.fromEntries(PROG_FIELDS.filter(([k]) => k !== 'months').map(([k]) => [k, (Number(p[k]) / 100).toFixed(2)])) })}>Edit</button>
            {!p.is_active && <button className="btn sm btn-ghost" aria-label={`Remove ${p.name}`} onClick={() => { if (window.confirm(`Remove ${p.name}?`)) run(async () => { await api(`/crm/loan-programs/${p.id}`, { method: 'DELETE' }); reload(); }, 'Program removed'); }}>×</button>}</td>}
        </tr>)}</tbody></table></div>}
    {calc?.skipped?.length > 0 && <p className="small muted">Not calculated: {calc.skipped.map((s: any) => `${s.plan} (${s.reason})`).join('; ')}.</p>}
    {assumptions && <p className="small muted">Estimate based on {money(Number(assumptions.balance_minor))} in {assumptions.loans} federal loan(s), consolidated at {assumptions.consolidation_rate_pct}% (weighted {assumptions.weighted_rate_pct}%)
      {assumptions.agi_minor != null ? `, ${assumptions.filing === 'married_joint' ? `household income ${money(Number(assumptions.household_agi_minor))} (married filing jointly${Number(assumptions.spouse_debt_minor) > 0 ? `, payment split by share of ${money(Number(assumptions.spouse_debt_minor))} spouse federal debt` : ''})` : `income ${money(Number(assumptions.agi_minor))}`}, family of ${assumptions.family_size}${assumptions.state ? ` in ${assumptions.state}` : ''}, ${assumptions.poverty_year} poverty guideline ${money(Number(assumptions.poverty_guideline) * 100)}` : ''}; income held flat.</p>}
    <p className="small muted">These are estimates. Official payment amounts and eligibility come from the StudentAid.gov Loan Simulator and the loan servicer; federal plans changed in 2025–2026 (for example the new Repayment Assistance Plan). Enter official figures with “Manually Add Program”. Editing an estimate turns it into a manual program. The active program fills the service agreement's Section 2.</p>
  </div>;
}

/** Left-column Client Snapshot: repayment plan, total debt, enrollment plan and length. */
export function ClientSnapshot({ leadId, refreshKey }: { leadId: string; refreshKey?: number }) {
  const d = useLoad(() => api(`/crm/clients/${leadId}/loan-programs`).then((r: any) => r.snapshot), [leadId, refreshKey]);
  const s = d.data; if (!s) return null;
  return <section className="slf-extra client-snapshot" aria-label="Client snapshot"><h3>Client Snapshot</h3>
    <dl className="cf-kv"><div><dt>Repayment plan</dt><dd>{s.repayment_plan ?? '—'}</dd></div><div><dt>Total federal debt</dt><dd>{money(s.federal_debt_minor)}{s.federal_loans ? ` (${s.federal_loans} loans)` : ''}</dd></div>
      <div><dt>Plan name</dt><dd>{s.plan_name ?? '—'}</dd></div><div><dt>Length</dt><dd>{s.plan_length_months ? `${s.plan_length_months} Mo. (Monthly)` : '—'}</dd></div>
      {s.monthly_payment_minor != null && <div><dt>Estimated payment</dt><dd>{money(s.monthly_payment_minor)}/mo · {s.months} months</dd></div>}</dl></section>;
}
