/**
 * Client file → Loans tab, built like Forth's "Retrieve Loans and Programs" (owner request 2026-12-06):
 *  - Upload the StudentAid.gov aid file ("Download My Aid Data" / NSLDS text file): every loan is listed with its type,
 *    school, dates, amount, disbursed, canceled, principal, interest, rate type, rate, status and Consolidation Type,
 *    with the outstanding total per loan type and for all loans;
 *  - Calculated Consolidation Loan Programs (the repayment estimates) with "details »": the plan year by year, income and
 *    poverty level growing each year (AGI growth editable, Recalculate), forgiveness, months and total payments;
 *  - everything editable: each loan (Edit / Delete / Add loan), and — for the super admin, for everyone — the columns,
 *    headings, Consolidation Type choices and the loan fields themselves (⚙ Customize).
 * The figures are estimates; StudentAid.gov's Loan Simulator and the servicer are authoritative.
 */
import { useEffect, useMemo, useState } from 'react';
import { api, money } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, useLoad } from '../components/ui';
import { CustomFieldsForm, changedCustom, formatValue, layoutFields, type Layout } from '../components/CustomFields';
import { arrangeColumns, GridEditor, gridOptions, gridTitle, publishGrid, useGrid, type ColDef, type GridDoc } from '../components/GridSettings';

type Run = (fn: () => Promise<unknown>, ok?: string) => Promise<void>;
const toMinor = (s: string) => { const t = String(s ?? '').replace(/[$,\s]/g, ''); if (t === '') return 0; const n = Number(t); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : NaN; };
const dollars = (m: any) => (m == null ? '' : (Number(m) / 100).toFixed(2));
const usDate = (iso: any) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? '')); return m ? `${m[2]}/${m[3]}/${m[1]}` : ''; };
const whole = (m: number) => `$${Math.round(m / 100).toLocaleString('en-US')}`;

/** Default Consolidation Type choices (the super admin can edit the list in ⚙ Customize). */
export const CONSOLIDATION_TYPES = [
  'A-Subsidized Federal Stafford Loans', 'D-Direct Subsidized Loans', 'G-Unsubsidized Federal Stafford Loans', 'L-Direct Unsubsidized Loans',
  'Direct PLUS Loans (Graduate/Professional)', 'Direct PLUS Loans (Parent)', 'FFEL PLUS Loans (Graduate/Professional)', 'FFEL PLUS Loans (Parent)',
  'Direct Consolidation Loans (Subsidized)', 'Direct Consolidation Loans (Unsubsidized)', 'Direct PLUS Consolidation Loans', 'FFEL Consolidation Loans',
  'Federal Supplemental Loans for Students (SLS)', 'Federally Insured Student Loans (FISL)', 'Federal Perkins Loans', 'National Direct / Defense Student Loans (Perkins)', 'Other',
];

/** One loan as the Loans tab shows it: the aid-file detail, or (for a loan typed in by hand) the same figures from the loan. */
function view(d: any) {
  const n = d.nslds ?? {};
  const interest = n.interest_minor ?? Number(d.interest_balance_minor ?? 0);
  const principal = n.principal_minor ?? Math.max(0, Number(d.current_balance_minor ?? 0) - interest);
  return {
    type: n.type ?? (d.loan_program ? String(d.loan_program).replace(/_/g, ' ').toUpperCase() : d.creditor_name), school: n.school ?? '', date: n.loan_date ?? '', repay_begin: n.repayment_begin_date ?? '',
    amount: n.amount_minor ?? (d.original_balance_minor != null ? Number(d.original_balance_minor) : null), disbursed: n.disbursed_minor ?? null, canceled: n.canceled_minor ?? null,
    principal, interest, rate_type: n.rate_type ?? '', rate: n.interest_rate ?? (d.apr_bp != null ? `${(d.apr_bp / 100).toFixed(2)}%` : ''),
    status_code: n.status_code ?? '', status: n.status ?? (d.loan_status ? String(d.loan_status).replace(/_/g, ' ').toUpperCase() : ''), consolidation: n.consolidation_type ?? '',
    servicer: d.servicer ?? '', plan: n.repayment_plan ?? '', type_code: n.type_code ?? '', closed: ['paid_off', 'settled', 'withdrawn'].includes(d.status),
    // what the client owes on it: the saved balance (principal + interest, or the Amount when those are not filled in)
    balance: Number(d.current_balance_minor ?? 0),
  };
}

/** Each Add / Edit loan field and the table column it is (one setting for both: name, order, shown or removed). */
const FORM_FIELDS: [string, string, any?][] = [
  ['type', 'type', { placeholder: 'e.g. DIRECT STAFFORD UNSUBSIDIZED' }], ['type_code', 'type_code', { placeholder: 'e.g. D2', maxLength: 10 }],
  ['school', 'school'], ['servicer', 'servicer'], ['loan_date', 'date', { type: 'date' }], ['repayment_begin_date', 'repay_begin', { type: 'date' }],
  ['amount', 'amount', { inputMode: 'decimal', placeholder: '0.00' }], ['disbursed', 'disbursed', { inputMode: 'decimal' }], ['canceled', 'canceled', { inputMode: 'decimal' }],
  ['principal', 'principal', { inputMode: 'decimal' }], ['interest', 'interest', { inputMode: 'decimal' }],
  ['rate_type', 'rate_type', { placeholder: 'FIXED or VARIABLE' }], ['rate', 'rate', { inputMode: 'decimal', placeholder: 'e.g. 6.55' }],
  ['status_code', 'status_code', { placeholder: 'e.g. RP', maxLength: 10 }], ['status', 'status', { placeholder: 'e.g. IN REPAYMENT' }], ['repayment_plan', 'plan'],
  ['consolidation_type', 'consolidation'],
];

/** The Loans tab settings with the table and the form as one. Older settings kept the form's removed fields in a separate
 *  list (options.form_hidden) and could differ from the table: the form is what was set up last, so it wins — its fields
 *  are the shown columns, in the form's order, and a column it removed drops any name it had been given. */
export function loansDoc(doc: GridDoc): GridDoc {
  const fh = doc.options.form_hidden; if (!fh) return doc;
  const { form_hidden: _drop, ...options } = doc.options;
  const order = new Map(FORM_FIELDS.map(([f, c], i) => [c, { i, removed: fh.includes(f) }]));
  const seen = new Set<string>();
  const columns = doc.columns.map((c) => {
    seen.add(c.key);
    const m = order.get(c.key);
    if (!m) return { ...c, order: 500 + (c.order ?? 0) };
    if (m.removed) return { key: c.key, hidden: true, order: m.i * 10 };
    const { hidden: _h, ...rest } = c; return { ...rest, order: m.i * 10 };
  });
  for (const [c, m] of order) if (!seen.has(c)) columns.push(m.removed ? { key: c, hidden: true, order: m.i * 10 } : { key: c, order: m.i * 10 });
  return { ...doc, columns, options };
}
type V = ReturnType<typeof view>;
const BUILTIN: (ColDef & { v: (x: V) => string; num?: boolean })[] = [
  { key: 'type', label: 'Type', v: (x) => x.type }, { key: 'type_code', label: 'Loan Type Code', v: (x) => x.type_code, hidden: true }, { key: 'school', label: 'Attending School Name', v: (x) => x.school },
  { key: 'date', label: 'Date', v: (x) => usDate(x.date) }, { key: 'repay_begin', label: 'Repayment Begin Date', v: (x) => usDate(x.repay_begin) },
  { key: 'amount', label: 'Amount', v: (x) => (x.amount != null ? whole(x.amount) : ''), num: true }, { key: 'disbursed', label: 'Disbursed Amount', v: (x) => (x.disbursed != null ? whole(x.disbursed) : ''), num: true },
  { key: 'canceled', label: 'Canceled Amount', v: (x) => (x.canceled != null ? whole(x.canceled) : ''), num: true },
  { key: 'principal', label: 'Principal Balance', v: (x) => whole(x.principal), num: true }, { key: 'interest', label: 'Interest Balance', v: (x) => whole(x.interest), num: true },
  { key: 'rate_type', label: 'Rate Type', v: (x) => x.rate_type }, { key: 'rate', label: 'Interest Rate', v: (x) => x.rate, num: true },
  { key: 'status_code', label: 'Status', v: (x) => x.status_code }, { key: 'status', label: 'Status Description', v: (x) => x.status },
  { key: 'consolidation', label: 'Consolidation Type', v: (x) => x.consolidation },
  { key: 'servicer', label: 'Servicer', v: (x) => x.servicer, hidden: true }, { key: 'plan', label: 'Current Repayment Plan', v: (x) => x.plan, hidden: true },
  { key: 'balance', label: 'Total Balance', v: (x) => whole(x.balance), num: true, hidden: true },
];

function useDebtLayout() {
  const [layout, setLayout] = useState<Layout | null>(null); const [n, setN] = useState(0);
  useEffect(() => { let live = true; api<any>('/designer/effective/layout/debts').then((r) => { if (live) setLayout(r.effective?.sections?.length ? r.effective : null); }).catch(() => { if (live) setLayout(null); }); return () => { live = false; }; }, [n]);
  return { layout, reload: () => setN((x) => x + 1) };
}
/** The Loans tab's columns, exactly as the super admin set them up there (names, order, shown, added fields such as
 *  Account Number), for showing the same loan information on other tabs (Enrollment, Loan Programs). */
export function useLoanColumns() {
  const g = useGrid('loans'); const dl = useDebtLayout();
  const doc = useMemo(() => loansDoc(g.doc), [g.doc]);
  const defs = useMemo(() => [...BUILTIN.map(({ key, label, hidden }) => ({ key, label, hidden })), ...layoutFields(dl.layout).map((f) => ({ key: `cf_${f.key}`, label: f.label }))], [dl.layout]);
  const cols = arrangeColumns(defs, doc).filter((c) => c.shown);
  const cell = (key: string, d: any) => {
    if (key.startsWith('cf_')) { const f = layoutFields(dl.layout).find((x) => `cf_${x.key}` === key); const s = f ? formatValue(f, d.custom?.[f.key]) : ''; return s === '—' ? '' : s; }
    if (!String(d.kind ?? '').startsWith('student_loan')) return '';
    return BUILTIN.find((b) => b.key === key)?.v(view(d)) ?? '';
  };
  const num = (key: string) => !!BUILTIN.find((b) => b.key === key)?.num;
  return { cols, cell, num, grid: { doc, reload: g.reload }, defs, layout: dl.layout, reloadLayout: dl.reload, choices: gridOptions(doc, 'consolidation_type', CONSOLIDATION_TYPES) };
}

/** The Loans tab's Add / Edit loan form, for editing a loan from another tab (same fields, same settings). */
export function LoanEditor({ leadId, loan, run, onDone }: { leadId: string; loan: any; run: Run; onDone: () => void }) {
  const { can } = useApp(); const c = useLoanColumns();
  return <LoanForm leadId={leadId} loan={loan} layout={c.layout} choices={c.choices} run={run} onDone={onDone} grid={c.grid} defs={c.defs} onGrid={c.grid.reload} onLayout={c.reloadLayout} designer={can('designer.write')} />;
}

/** The client's student loans with the Loans tab's columns and Edit (Loan Programs tab). */
export function LoansOverview({ leadId, debts, run }: { leadId: string; debts: any[]; run: Run }) {
  const { can } = useApp(); const ro = !can('crm.write'); const c = useLoanColumns();
  const [editing, setEditing] = useState<any>(null);
  const loans = debts.filter((d) => String(d.kind).startsWith('student_loan') && d.status !== 'withdrawn');
  if (!loans.length) return null;
  return <section className="loans-overview" aria-label="The client's loans">
    <h4>Loans <small className="muted">({loans.length} · {money(loans.reduce((s, d) => s + (['paid_off', 'settled'].includes(d.status) ? 0 : Number(d.current_balance_minor)), 0))})</small></h4>
    {editing && <LoanEditor key={editing.id} leadId={leadId} loan={editing} run={run} onDone={() => setEditing(null)} />}
    <div className="table-scroll"><table className="table compact"><thead><tr>{c.cols.map((x) => <th key={x.key} className={c.num(x.key) ? 'num' : ''}>{x.label}</th>)}{!ro && <th />}</tr></thead>
      <tbody>{loans.map((d) => <tr key={d.id}>{c.cols.map((x) => <td key={x.key} className={c.num(x.key) ? 'num' : ''}>{c.cell(x.key, d)}</td>)}
        {!ro && <td><button className="btn sm btn-ghost" onClick={() => setEditing(d)}>Edit</button></td>}</tr>)}</tbody></table></div>
  </section>;
}

function csv(name: string, rows: string[][]) {
  const text = rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = name; a.click(); URL.revokeObjectURL(a.href);
}

export function StudentLoansTab({ leadId, debts, run, clientNo }: { leadId: string; debts: any[]; run: Run; clientNo?: string }) {
  const { can } = useApp(); const ro = !can('crm.write'); const designer = can('designer.write');
  const g = useGrid('loans'); const dl = useDebtLayout();
  const grid = useMemo(() => ({ doc: loansDoc(g.doc), reload: g.reload }), [g.doc, g.reload]);
  const [editing, setEditing] = useState<any>(null); const [customize, setCustomize] = useState(false);
  const loans = debts.filter((d) => String(d.kind).startsWith('student_loan') && d.status !== 'withdrawn');
  const defs = useMemo(() => [...BUILTIN.map(({ key, label, hidden }) => ({ key, label, hidden })),
    ...layoutFields(dl.layout).map((f) => ({ key: `cf_${f.key}`, label: f.label }))], [dl.layout]);
  const cols = arrangeColumns(defs, grid.doc).filter((c) => c.shown);
  const consolidationChoices = gridOptions(grid.doc, 'consolidation_type', CONSOLIDATION_TYPES);
  const cell = (c: { key: string }, d: any, v: V) => {
    if (c.key.startsWith('cf_')) { const f = layoutFields(dl.layout).find((x) => `cf_${x.key}` === c.key); const s = f ? formatValue(f, d.custom?.[f.key]) : ''; return s === '—' ? '' : s; }
    return BUILTIN.find((b) => b.key === c.key)?.v(v) ?? '';
  };
  // outstanding (principal + interest) per loan type, as the aid file groups them, and for all loans
  const totals = new Map<string, number>(); let all = 0;
  for (const d of loans) { const v = view(d); const amt = v.closed ? 0 : v.balance; totals.set(v.type, (totals.get(v.type) ?? 0) + amt); all += amt; }
  const setConsolidation = (d: any, value: string) => run(() => api(`/crm/debts/${d.id}`, { method: 'PATCH', body: { nslds: { consolidation_type: value || null } } }), 'Consolidation type saved');
  const remove = (d: any) => { if (window.confirm(`Delete this loan (${view(d).type}) from the client's file?`)) run(() => api(`/crm/debts/${d.id}`, { method: 'DELETE' }), 'Loan deleted'); };
  return <div className="slf-pane student-loans">
    <div className="row between wrap"><h4 className="lp-title">{gridTitle(grid.doc, 'heading', 'Student Loans')}</h4>
      <span className="row wrap">
        {!ro && <NsldsUpload leadId={leadId} run={run} />}
        {!ro && !editing && <button className="btn sm" onClick={() => setEditing({})}>Add loan</button>}
        <button className="btn sm btn-ghost" disabled={!loans.length} onClick={() => csv(`loans-${clientNo ?? leadId}.csv`, [cols.map((c) => c.label), ...loans.map((d) => cols.map((c) => cell(c, d, view(d))))])}>Export</button>
        {designer && <button className="btn sm btn-ghost" onClick={() => setCustomize(true)} title="Columns, headings, Consolidation Type choices and loan fields — for everyone">⚙ Customize</button>}
      </span></div>
    {loans.length > 0 && <div className="sl-totals" role="group" aria-label="Outstanding balance by loan type">
      {[...totals.entries()].map(([t, v]) => <div key={t}><small>{t}</small><b>{money(v)}</b></div>)}
      <div className="sl-all"><small>ALL LOANS</small><b>{money(all)}</b></div></div>}
    {editing && <LoanForm key={editing.id ?? 'new'} leadId={leadId} loan={editing.id ? editing : null} layout={dl.layout} choices={consolidationChoices} run={run} onDone={() => setEditing(null)}
      grid={grid} defs={defs} onGrid={grid.reload} onLayout={dl.reload} designer={designer} />}
    {loans.length === 0 ? <Empty>No student loans yet. Upload the client's StudentAid.gov aid file (“Download My Aid Data”) or add a loan by hand.</Empty> :
      <div className="table-scroll"><table className="table compact sl-table"><thead><tr>{cols.map((c) => <th key={c.key} className={BUILTIN.find((b) => b.key === c.key)?.num ? 'num' : ''}>{c.label}</th>)}{!ro && <th />}</tr></thead>
        <tbody>{loans.map((d) => { const v = view(d); return <tr key={d.id} className={v.closed ? 'muted' : ''}>
          {cols.map((c) => <td key={c.key} className={BUILTIN.find((b) => b.key === c.key)?.num ? 'num' : ''}>
            {c.key === 'consolidation' && !ro ? <select aria-label={`Consolidation type for ${v.type}`} value={v.consolidation} onChange={(e) => setConsolidation(d, e.target.value)}>
              <option value="">—</option>{[...new Set([...consolidationChoices, ...(v.consolidation ? [v.consolidation] : [])])].map((o) => <option key={o} value={o}>{o}</option>)}</select>
              : c.key === 'type' ? <>{cell(c, d, v)}{v.closed && <> <Badge tone="muted">closed</Badge></>}</> : cell(c, d, v)}</td>)}
          {!ro && <td className="nowrap"><button className="btn sm btn-ghost" aria-label={`Edit ${v.type}`} onClick={() => setEditing(d)}>Edit</button>
            {!['enrolled', 'in_negotiation', 'settled'].includes(d.status) && <button className="btn sm btn-ghost" aria-label={`Delete ${v.type}`} onClick={() => remove(d)}>×</button>}</td>}
        </tr>; })}</tbody></table></div>}
    <ConsolidationPrograms leadId={leadId} run={run} refreshKey={loans.map((d) => `${d.id}:${d.current_balance_minor}:${d.apr_bp}`).join('|')} />
    {customize && <GridEditor gridKey="loans" title="Loans tab" defs={defs} doc={grid.doc}
      titles={[['heading', 'Student Loans']]} options={[['consolidation_type', 'Consolidation Type', CONSOLIDATION_TYPES]]}
      fields={{ module: 'debts', section: 'Loan fields', layout: dl.layout, onChanged: dl.reload }}
      onClose={() => setCustomize(false)} onSaved={() => { setCustomize(false); grid.reload(); }} />}
  </div>;
}

/** Add or edit one loan: every aid-file figure, the servicer and the added fields. */
function LoanForm({ leadId, loan, layout, choices, run, onDone, grid, defs, onGrid, onLayout, designer }: { leadId: string; loan: any; layout: Layout | null; choices: string[]; run: Run; onDone: () => void;
  grid: { doc: GridDoc }; defs: ColDef[]; onGrid: () => void; onLayout: () => void; designer: boolean }) {
  const v = loan ? view(loan) : null;
  const [f, setF] = useState<any>(() => ({
    type: v?.type ?? '', type_code: loan?.nslds?.type_code ?? '', school: v?.school ?? '', loan_date: v?.date ?? '', repayment_begin_date: v?.repay_begin ?? '',
    amount: dollars(v?.amount), disbursed: dollars(v?.disbursed), canceled: dollars(v?.canceled), principal: dollars(v?.principal ?? null), interest: dollars(v?.interest ?? null),
    rate_type: v?.rate_type ?? '', rate: v ? String(v.rate).replace('%', '') : '', status_code: v?.status_code ?? '', status: v?.status ?? '', consolidation_type: v?.consolidation ?? '',
    repayment_plan: v?.plan ?? '', servicer: loan?.servicer ?? '', custom: { ...(loan?.custom ?? {}) },
  }));
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const [problems, setProblems] = useState<string[]>([]);
  const rateNum = () => Number(String(f.rate).replace(/[%\s]/g, ''));
  // what is wrong, named field by field (shown when Save is pressed)
  const check = () => {
    const out: string[] = [];
    for (const [k, l] of [['amount', 'Amount'], ['disbursed', 'Disbursed amount'], ['canceled', 'Canceled amount'], ['principal', 'Principal balance'], ['interest', 'Interest balance']] as const)
      if (Number.isNaN(toMinor(f[k]))) out.push(`${l}: enter a number like 7000.00`);
    if (String(f.rate).trim() !== '' && !(rateNum() >= 0 && rateNum() <= 100)) out.push('Interest rate: enter a number like 6.55');
    return out;
  };
  const save = () => {
    const p = check(); setProblems(p); if (p.length) return;
    // Type is filled in for you when left empty: the loan type code, or "FEDERAL STUDENT LOAN"
    const type = (f.type.trim() || f.type_code.trim().toUpperCase() || 'FEDERAL STUDENT LOAN').slice(0, 120);
    const rate = String(f.rate).trim() !== '' ? rateNum() : null;
    return run(async () => {
      const nslds = { type, type_code: f.type_code.trim().toUpperCase().slice(0, 10), school: f.school.trim() || null, loan_date: f.loan_date || null, repayment_begin_date: f.repayment_begin_date || null,
        amount_minor: toMinor(f.amount), disbursed_minor: toMinor(f.disbursed), canceled_minor: toMinor(f.canceled), principal_minor: toMinor(f.principal), interest_minor: toMinor(f.interest),
        rate_type: f.rate_type.trim() || null, interest_rate: rate != null ? `${rate}%` : null, status_code: f.status_code.trim() || null, status: f.status.trim() || null,
        repayment_plan: f.repayment_plan.trim() || null, consolidation_type: f.consolidation_type || null };
      // the balance: principal + interest, or — when neither is filled in — the Amount
      const owed = nslds.principal_minor + nslds.interest_minor > 0 ? nslds.principal_minor + nslds.interest_minor : nslds.amount_minor;
      const body: any = { nslds, current_balance_minor: owed, apr_bp: rate != null ? Math.round(rate * 100) : null, servicer: f.servicer.trim() || null };
      const c = changedCustom(layout, loan?.custom ?? {}, f.custom ?? {}); if (Object.keys(c).length) body.custom = c;
      if (loan) await api(`/crm/debts/${loan.id}`, { method: 'PATCH', body });
      else await api(`/crm/clients/${leadId}/debts`, { body: { ...Object.fromEntries(Object.entries(body).filter(([, x]) => x !== null)), kind: 'student_loan_federal', creditor_name: (f.servicer.trim() || type).slice(0, 120).padEnd(2, '.') } });
      onDone();
    }, loan ? 'Loan updated' : 'Loan added');
  };
  // ── the super admin shapes this form for everyone: remove a built-in field (×), restore it, add / rename / delete own fields.
  // The form and the table are one setting: a field here is the column below, with the same name and order.
  const arranged = arrangeColumns(defs, grid.doc);
  const formCols = arranged.flatMap((c) => { const fk = FORM_FIELDS.find(([, col]) => col === c.key); return fk ? [{ ...c, field: fk[0], props: fk[2] }] : []; });
  const shownFields = formCols.filter((c) => c.shown); const removedFields = formCols.filter((c) => !c.shown);
  const setShown = (colKey: string, shown: boolean) => run(async () => {
    const columns = arranged.map((c, i) => ({ key: c.key, ...(c.label.trim() !== c.defaultLabel ? { label: c.label } : {}), ...((c.key === colKey ? shown : c.shown) ? {} : { hidden: true }), order: i * 10 }));
    await publishGrid('loans', { ...grid.doc, columns }); onGrid();
  }, shown ? 'Field restored (form and table)' : 'Field removed from the form and the table, for everyone');
  const [nf, setNf] = useState({ label: '', type: 'text', options: '' });
  const fieldCall = (fn: () => Promise<unknown>, ok: string) => run(async () => { await fn(); window.dispatchEvent(new Event('aeth:layout')); onLayout(); }, ok);
  const addField = () => fieldCall(async () => {
    await api('/agreements/field-catalog/custom', { body: { module: 'debts', section: 'Loan fields', label: nf.label.trim(), type: nf.type, ...(nf.type === 'dropdown' ? { options: nf.options.split(',').map((x) => x.trim()).filter(Boolean) } : {}) } });
    setNf({ label: '', type: 'text', options: '' });
  }, 'Field added for everyone');
  const deleteField = (key: string, label: string) => { if (window.confirm(`Delete the field “${label}” for everyone? Values already saved stay in the record history.`)) fieldCall(() => api(`/agreements/field-catalog/custom/cf_debts_${key}`, { method: 'DELETE' }), 'Field deleted'); };
  const renameField = (key: string, label: string) => { const n = window.prompt('New field name:', label)?.trim(); if (n && n !== label) fieldCall(() => api(`/agreements/field-catalog/custom/cf_debts_${key}`, { method: 'PATCH', body: { label: n } }), 'Field renamed'); };
  const removeBtn = (colKey: string, l: string) => designer && <button type="button" className="btn-link sl-remove" title={`Remove “${l}” from this form and the table, for everyone`} aria-label={`Remove the ${l} field`}
    onClick={() => { if (window.confirm(`Remove “${l}” from the loan form and the table for everyone? Values already saved are kept (restore it below).`)) setShown(colKey, false); }}>×</button>;
  const custom = layoutFields(layout);
  const money$ = new Set(['amount', 'disbursed', 'canceled', 'principal', 'interest']);
  const labelOf = (c: { label: string; field: string }) => (money$.has(c.field) ? `${c.label} ($)` : c.field === 'rate' ? `${c.label} (%)` : c.label);
  return <div className="note"><h4>{loan ? 'Edit loan' : 'Add loan'}</h4><div className="form-grid">
    {shownFields.map((c) => { const k = c.field; const l = labelOf(c); return k === 'consolidation_type'
      ? <Field key={k} label={l}><span className="row sl-field"><select aria-label={l} value={f.consolidation_type} onChange={set('consolidation_type')}><option value="">—</option>
        {[...new Set([...choices, ...(f.consolidation_type ? [f.consolidation_type] : [])])].map((o) => <option key={o} value={o}>{o}</option>)}</select>{removeBtn(c.key, c.label)}</span></Field>
      : <Field key={k} label={l}><span className="row sl-field"><input aria-label={l} value={f[k]} onChange={set(k)} {...(c.props ?? {})} />{removeBtn(c.key, c.label)}</span></Field>; })}
  </div>
  {shownFields.some((c) => c.field === 'amount') && !shownFields.some((c) => c.field === 'principal' || c.field === 'interest') && <p className="small muted">The Amount is used as the loan's balance.</p>}
  {layout && <CustomFieldsForm layout={layout} value={f.custom ?? {}} onChange={(c) => setF({ ...f, custom: c })} />}
  {designer && <div className="sl-form-fields">
    <b>Fields on this form</b> <small className="muted">— changes apply to every user and account right away</small>
    {custom.length > 0 && <div className="row wrap">{custom.map((x) => <span key={x.key} className="cf-chip">{x.label}
      <button type="button" className="btn-link" onClick={() => renameField(x.key, x.label)}>rename</button><button type="button" className="btn-link" aria-label={`Delete the ${x.label} field`} onClick={() => deleteField(x.key, x.label)}>delete</button></span>)}</div>}
    {removedFields.length > 0 && <div className="row wrap"><small className="muted">Removed:</small>{removedFields.map((c) => <span key={c.key} className="cf-chip">{c.label}
      <button type="button" className="btn-link" onClick={() => setShown(c.key, true)}>restore</button></span>)}</div>}
    <div className="row wrap"><Field label="New field"><input aria-label="New loan field name" maxLength={80} value={nf.label} placeholder="e.g. PSLF employer, Servicer account #" onChange={(e) => setNf({ ...nf, label: e.target.value })} /></Field>
      <Field label="Type"><select aria-label="New loan field type" value={nf.type} onChange={(e) => setNf({ ...nf, type: e.target.value })}>{FIELD_TYPES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
      {nf.type === 'dropdown' && <Field label="Choices (comma separated)"><input aria-label="New loan field choices" value={nf.options} onChange={(e) => setNf({ ...nf, options: e.target.value })} /></Field>}
      <button type="button" className="btn" disabled={!nf.label.trim() || (nf.type === 'dropdown' && !nf.options.trim())} onClick={addField}>+ Add field</button></div>
  </div>}
  {problems.length > 0 && <ul className="bad-text small" role="alert">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
  <div className="row"><button className="btn btn-gold" onClick={save}>Save</button><button className="btn btn-ghost" onClick={onDone}>Cancel</button>
    <small className="muted">Only fill in what you have — every field is optional.</small></div></div>;
}
const FIELD_TYPES: [string, string][] = [['text', 'Text'], ['long_text', 'Long text'], ['number', 'Number'], ['currency', 'Money ($)'], ['percentage', 'Percent'], ['date', 'Date'], ['boolean', 'Yes / No'], ['dropdown', 'Dropdown'], ['email', 'Email'], ['phone', 'Phone']];

/** Upload NSLDS Loan File: preview the loans in the file, choose, add them (refreshing the ones already on file). */
function NsldsUpload({ leadId, run }: { leadId: string; run: Run }) {
  const [found, setFound] = useState<{ text: string; loans: any[]; pick: string[] } | null>(null); const [msg, setMsg] = useState('');
  const read = (file?: File) => { if (!file) return; setMsg('');
    if (file.size > 3_000_000) { setMsg('The file is too large for an aid file.'); return; }
    file.text().then((text) => run(async () => { const r = await api(`/crm/clients/${leadId}/nslds`, { body: { text, dry_run: true } }); setFound({ text, loans: r.loans, pick: r.loans.map((l: any) => l.ref) }); })); };
  const add = () => run(async () => { const r = await api(`/crm/clients/${leadId}/nslds`, { body: { text: found!.text, refs: found!.pick } }); setFound(null); setMsg(`${r.added} loan(s) added and ${r.updated} refreshed.`); }, 'Loans imported from the aid file');
  return <>
    <label className="btn sm btn-gold" title="The text file the client downloads from StudentAid.gov → My Aid → Download My Aid Data. Only the loans are read; the file is not kept.">
      Upload NSLDS Loan File<input type="file" accept=".txt,text/plain" hidden aria-label="Upload NSLDS loan file" onChange={(e) => { read(e.target.files?.[0]); e.target.value = ''; }} /></label>
    {msg && <span className="ok-text small" role="status">{msg}</span>}
    {found && <div className="pdf-modal" role="dialog" aria-modal="true" aria-label="Loans found in the aid file"><div className="row between"><b>{found.loans.length} loan(s) found in the file</b><button className="btn" onClick={() => setFound(null)}>Cancel</button></div>
      <p className="small muted">Closed loans (paid in full, cancelled, consolidated) are added as history and never count in balances or estimates.</p>
      <div className="table-scroll"><table className="table compact"><thead><tr><th /><th>Type</th><th>School</th><th>Date</th><th className="num">Principal</th><th className="num">Interest</th><th className="num">Rate</th><th>Status</th><th /></tr></thead>
        <tbody>{found.loans.map((l) => <tr key={l.ref}><td><input type="checkbox" aria-label={`Import ${l.type}`} checked={found.pick.includes(l.ref)} onChange={(e) => setFound({ ...found, pick: e.target.checked ? [...found.pick, l.ref] : found.pick.filter((x) => x !== l.ref) })} /></td>
          <td>{l.type}</td><td>{l.school ?? ''}</td><td>{usDate(l.loan_date)}</td><td className="num">{money(l.principal_minor)}</td><td className="num">{money(l.interest_minor)}</td>
          <td className="num">{l.apr_bp != null ? `${(l.apr_bp / 100).toFixed(2)}%` : ''}</td><td>{l.status ?? ''}{!l.open && <> <Badge tone="muted">closed</Badge></>}</td><td>{l.on_file && <Badge tone="cyan">on file — refresh</Badge>}</td></tr>)}</tbody></table></div>
      <div className="row"><button className="btn btn-gold" disabled={!found.pick.length} onClick={add}>Add {found.pick.length} loan(s)</button></div></div>}
  </>;
}

const PROGRAM_COLS: ColDef[] = [{ key: 'plan', label: 'Repayment Plans' }, { key: 'months', label: 'Months in Repayment' }, { key: 'initial', label: 'Initial Monthly Payments' },
  { key: 'final', label: 'Final Monthly Payments', hidden: true }, { key: 'total', label: 'Total Prin and Int' }, { key: 'interest', label: 'Interest', hidden: true }, { key: 'forgiven', label: 'Amount Forgiven' }];
const SCHEDULABLE = ['standard', 'graduated', 'extended_fixed', 'extended_graduated', 'paye', 'ibr', 'ibr_new', 'icr'];

/** Calculated Consolidation Loan Programs: the estimates for the loans above, each with "details »". */
function ConsolidationPrograms({ leadId, run, refreshKey }: { leadId: string; run: Run; refreshKey: string }) {
  const { can } = useApp(); const ro = !can('crm.write'); const designer = can('designer.write');
  const grid = useGrid('loan_consolidation'); const [customize, setCustomize] = useState(false);
  const d = useLoad(() => api<any>(`/crm/clients/${leadId}/loan-programs`), [leadId, refreshKey]);
  const [calc, setCalc] = useState<any>(null); const [open, setOpen] = useState<string | null>(null);
  const programs: any[] = (calc?.programs ?? d.data?.programs ?? []).filter((p: any) => p.source === 'calculated');
  // built-in columns plus the fields the super admin created (⚙ Customize → + New field)
  const defs = useMemo(() => [...PROGRAM_COLS, ...grid.doc.columns.filter((c) => c.key.startsWith('x_')).map((c) => ({ key: c.key, label: c.label ?? c.key.slice(2) }))], [grid.doc]);
  const cols = arrangeColumns(defs, grid.doc).filter((c) => c.shown);
  const saveCustom = (p: any, key: string, value: string) => { if ((p.custom?.[key] ?? '') === value.trim()) return;
    run(async () => { const r = await api<any>(`/crm/loan-programs/${p.id}/custom`, { method: 'PUT', body: { [key]: value } }); if (calc) setCalc({ ...calc, programs: calc.programs.map((x: any) => (x.id === r.id ? r : x)) }); else d.reload(); }, 'Saved'); };
  const val = (k: string, p: any) => ({ months: p.months, initial: money(Number(p.initial_payment_minor)), final: money(Number(p.final_payment_minor)), total: money(Number(p.total_paid_minor)),
    interest: money(Number(p.interest_minor)), forgiven: money(Number(p.forgiven_minor)) } as Record<string, any>)[k];
  return <section className="sl-programs" aria-label="Calculated consolidation loan programs">
    <div className="row between wrap"><h4>{gridTitle(grid.doc, 'heading', 'Calculated Consolidation Loan Programs')}</h4>
      <span className="row">{!ro && <button className="btn sm btn-gold" onClick={() => run(async () => { setCalc(await api(`/crm/clients/${leadId}/loan-programs/calculate`, { body: {} })); }, 'Loan programs calculated')}>Retrieve Loans and Programs</button>}
        {designer && <button className="btn sm btn-ghost" onClick={() => setCustomize(true)}>⚙ Customize</button>}</span></div>
    {programs.length === 0 ? <p className="small muted">No calculated programs yet. Add the loans above, the client's income, tax filing status and family size (Loan Programs → Student Loan Calculator), then Retrieve Loans and Programs.</p> :
      <div className="table-scroll"><table className="table compact"><thead><tr>{cols.map((c) => <th key={c.key} className={c.key === 'plan' || c.key.startsWith('x_') ? '' : 'num'}>{c.label}</th>)}</tr></thead>
        <tbody>{programs.map((p) => <tr key={p.id} className={p.is_active ? 'lp-active' : ''}>{cols.map((c) => c.key === 'plan'
          ? <td key={c.key}>{p.name}{SCHEDULABLE.includes(p.plan_key) && <> <button className="btn-link" aria-expanded={open === p.plan_key} onClick={() => setOpen(open === p.plan_key ? null : p.plan_key)}>details »</button></>}{p.is_active && <> <Badge tone="ok">active</Badge></>}</td>
          : c.key.startsWith('x_') ? <td key={c.key}>{ro ? (p.custom?.[c.key] ?? '') : <input key={`${p.id}:${p.custom?.[c.key] ?? ''}`} aria-label={`${c.label} for ${p.name}`} maxLength={500} defaultValue={p.custom?.[c.key] ?? ''}
              onBlur={(e) => saveCustom(p, c.key, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} style={{ minWidth: 120 }} />}</td>
          : <td key={c.key} className="num">{val(c.key, p)}</td>)}</tr>)}</tbody></table></div>}
    {open && <PlanDetails key={open} leadId={leadId} plan={open} onClose={() => setOpen(null)} />}
    <p className="small muted">Estimates for planning. Official payments and eligibility come from the StudentAid.gov Loan Simulator and the servicer. Choose the program the client qualifies for on the Loan Programs tab.</p>
    {customize && <GridEditor gridKey="loan_consolidation" title="Calculated Consolidation Loan Programs" defs={defs} doc={grid.doc} titles={[['heading', 'Calculated Consolidation Loan Programs']]} newColumns
      onClose={() => setCustomize(false)} onSaved={() => { setCustomize(false); grid.reload(); }} />}
  </section>;
}

/** "details »": the plan year by year (like the PAYE worksheet). Nothing is saved. */
function PlanDetails({ leadId, plan, onClose }: { leadId: string; plan: string; onClose: () => void }) {
  const [growth, setGrowth] = useState('5'); const [pov, setPov] = useState('3.3'); const [q, setQ] = useState({ g: '5', p: '3.3' });
  const [data, setData] = useState<any>(null); const [err, setErr] = useState<unknown>(null);
  useEffect(() => { let live = true; setErr(null);
    api<any>(`/crm/clients/${leadId}/loan-programs/schedule?plan=${plan}&agi_growth=${encodeURIComponent(q.g)}&poverty_growth=${encodeURIComponent(q.p)}`).then((r) => { if (live) setData(r); }).catch((e) => { if (live) setErr(e); });
    return () => { live = false; }; }, [leadId, plan, q]);
  const income = data?.rows?.[0]?.agi_minor != null;
  const ok = (s: string) => s.trim() !== '' && Number.isFinite(Number(s)) && Number(s) >= -20 && Number(s) <= 50;
  return <div className="note sl-details" aria-label={`Loan calculator ${data?.name ?? ''}`}>
    <div className="row between"><b>Loan Calculator — {data?.name ?? '…'}</b><button className="btn sm btn-ghost" onClick={onClose}>Close</button></div>
    <ErrorNote error={err} />
    {data && <>
      <div className="sl-details-head">
        <dl className="cf-kv"><div><dt>Total Debt (d)</dt><dd>{money(data.total_debt_minor)}</dd></div><div><dt>Weighted Interest Rate (i)</dt><dd>{data.weighted_rate_pct}% <small className="muted">(consolidated {data.consolidation_rate_pct}%)</small></dd></div>
          {income && <div><dt>Poverty Level (pl)</dt><dd>{money(data.poverty_minor)} <small className="muted">({data.poverty_year} guideline)</small></dd></div>}</dl>
        {income && <div className="row wrap"><Field label="AGI Growth Rate (%)"><input aria-label="AGI growth rate" inputMode="decimal" value={growth} onChange={(e) => setGrowth(e.target.value)} style={{ width: 80 }} /></Field>
          <Field label="Poverty Level Growth (%)"><input aria-label="Poverty level growth rate" inputMode="decimal" value={pov} onChange={(e) => setPov(e.target.value)} style={{ width: 80 }} /></Field>
          <button className="btn sm btn-gold" disabled={!ok(growth) || !ok(pov)} onClick={() => setQ({ g: growth.trim(), p: pov.trim() })}>Recalculate</button></div>}
        {data.formula && <code className="sl-formula">{data.formula}</code>}
      </div>
      <div className="table-scroll" style={{ maxHeight: 420 }}><table className="table compact"><thead><tr><th>Year</th>{income && <><th className="num">AGI</th><th className="num">Poverty Level</th></>}<th className="num">Monthly Payment</th><th className="num">Remaining Balance</th></tr></thead>
        <tbody>{data.rows.map((r: any) => <tr key={r.year}><td>{r.year}</td>{income && <><td className="num">{money(r.agi_minor)}</td><td className="num">{money(r.poverty_minor)}</td></>}<td className="num">{money(r.monthly_payment_minor)}</td><td className="num">{money(r.balance_minor)}</td></tr>)}</tbody></table></div>
      <p className="sl-details-foot"><b>Forgiveness Amount: {money(data.forgiven_minor)}</b><br /><b>Months In Repayment (r): {data.months}</b><br /><b>Total Payments: {money(data.total_paid_minor)}</b></p>
    </>}
  </div>;
}
