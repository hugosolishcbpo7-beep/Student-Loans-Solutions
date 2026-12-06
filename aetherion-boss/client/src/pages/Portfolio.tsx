/**
 * Portfolio & legal entities (blueprint §2.2, §5, §7.2): legal entities, brand → operating entity, ownership, each
 * entity's own books, and the derived consolidated view. Nothing here infers ownership from a name.
 */
import { useState } from 'react';
import { api, money, when } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, PageHeader, Panel, useLoad } from '../components/ui';

const FORMS: [string, string][] = [['llc', 'LLC'], ['corporation', 'Corporation'], ['s_corporation', 'S corporation'], ['partnership', 'Partnership'],
  ['sole_proprietorship', 'Sole proprietorship'], ['nonprofit', 'Nonprofit'], ['trust', 'Trust'], ['other', 'Other']];
const formLabel = (f: string) => FORMS.find(([k]) => k === f)?.[1] ?? f;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const TABS = [['entities', 'Legal entities'], ['brands', 'Brands → entity'], ['ownership', 'Ownership'], ['access', 'Finance access'], ['books', 'Entity books'], ['profitability', 'Profitability'], ['consolidated', 'Consolidated view']] as const;
type Tab = typeof TABS[number][0];
/** Today's date where the user is (not UTC): an evening entry must not land on tomorrow's date. */
const localToday = () => new Date().toLocaleDateString('en-CA');

export default function Portfolio() {
  const { can } = useApp();
  const [tab, setTab] = useState<Tab>('entities');
  const entities = useLoad<any[]>(() => api('/portfolio/entities'));
  const [err, setErr] = useState<unknown>(null); const [msg, setMsg] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, ok: string) => { setErr(null); setMsg(null); try { await fn(); setMsg(ok); entities.reload(); } catch (e) { setErr(e); } };
  const list = entities.data ?? [];
  return (
    <div>
      <PageHeader glyph="network" title="Portfolio & legal entities"
        subtitle="Legal entities are separate from brands and business units. Each entity keeps its own books; the consolidated view is derived and never merges them." />
      <div className="tabs" role="tablist">{TABS.map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{label}</button>)}</div>
      {msg && <p className="ok-text" role="status">{msg}</p>}<ErrorNote error={err ?? entities.error} />
      {tab === 'entities' && <Entities list={list} run={run} />}
      {tab === 'brands' && <Brands entities={list} run={run} />}
      {tab === 'ownership' && <Ownership entities={list} run={run} />}
      {tab === 'access' && (can('users.manage') ? <Access entities={list} run={run} /> : <Empty>Managing finance access needs the users.manage permission.</Empty>)}
      {tab === 'books' && (can('finance.read') ? <Books entities={list} /> : <Empty>Viewing books needs the finance.read permission.</Empty>)}
      {tab === 'profitability' && (can('finance.read') ? <Profitability /> : <Empty>Profitability needs the finance.read permission.</Empty>)}
      {tab === 'consolidated' && (can('finance.read') ? <Consolidated /> : <Empty>The consolidated view needs the finance.read permission.</Empty>)}
    </div>
  );
}

type Run = (fn: () => Promise<unknown>, ok: string) => Promise<void>;

function Entities({ list, run }: { list: any[]; run: Run }) {
  const blank = { legal_name: '', legal_form: 'llc', jurisdiction_country: 'US', jurisdiction_region: '', registration_number: '', tax_id: '', functional_currency: 'USD', fiscal_year_start_month: 1, notes: '' };
  const [f, setF] = useState(blank); const [open, setOpen] = useState(false); const [revealed, setRevealed] = useState<Record<string, string>>({});
  const set = (k: keyof typeof blank, v: string | number) => setF({ ...f, [k]: v });
  const create = () => run(async () => {
    const body: Record<string, unknown> = { ...f, fiscal_year_start_month: Number(f.fiscal_year_start_month) };
    for (const k of ['jurisdiction_region', 'registration_number', 'tax_id', 'notes']) if (!body[k]) delete body[k];
    await api('/portfolio/entities', { body }); setF(blank); setOpen(false);
  }, 'Legal entity created with its own book');
  const reveal = (id: string) => run(async () => { const r = await api<{ tax_id: string }>(`/portfolio/entities/${id}/reveal-tax-id`, { body: {} }); setRevealed({ ...revealed, [id]: r.tax_id }); }, 'Tax ID revealed (this view is recorded in the audit log)');
  return (
    <>
      <Panel title="Legal entities" actions={<button className="btn sm btn-gold" onClick={() => setOpen(!open)}>{open ? 'Cancel' : '+ Add legal entity'}</button>}>
        <p className="muted small">Enter the actual registered details. A brand or business name does not establish a legal entity.</p>
        {open && <div className="form-grid">
          <Field label="Legal name *"><input value={f.legal_name} onChange={(e) => set('legal_name', e.target.value)} placeholder="e.g. Example Holdings LLC" /></Field>
          <Field label="Legal form *"><select value={f.legal_form} onChange={(e) => set('legal_form', e.target.value)}>{FORMS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label="Country (2 letters) *"><input value={f.jurisdiction_country} maxLength={2} onChange={(e) => set('jurisdiction_country', e.target.value.toUpperCase())} /></Field>
          <Field label="State / region"><input value={f.jurisdiction_region} onChange={(e) => set('jurisdiction_region', e.target.value)} placeholder="e.g. CA" /></Field>
          <Field label="Registration number"><input value={f.registration_number} onChange={(e) => set('registration_number', e.target.value)} /></Field>
          <Field label="Tax ID (stored encrypted)"><input type="password" autoComplete="off" value={f.tax_id} onChange={(e) => set('tax_id', e.target.value)} /></Field>
          <Field label="Book currency *"><input value={f.functional_currency} maxLength={3} onChange={(e) => set('functional_currency', e.target.value.toUpperCase())} /></Field>
          <Field label="Fiscal year starts"><select value={f.fiscal_year_start_month} onChange={(e) => set('fiscal_year_start_month', Number(e.target.value))}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></Field>
          <Field label="Notes"><input value={f.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
          <div><button className="btn btn-gold" disabled={f.legal_name.trim().length < 2} onClick={create}>Create legal entity</button></div>
        </div>}
        {list.length === 0 ? <Empty>No legal entities configured yet.</Empty> : <table className="table"><thead><tr><th>Legal name</th><th>Form</th><th>Jurisdiction</th><th>Tax ID</th><th>Book</th><th>Brands</th><th>Records</th><th>Status</th><th /></tr></thead>
          <tbody>{list.map((e) => <tr key={e.id}>
            <td><b>{e.legal_name}</b>{e.registration_number && <><br /><small className="muted">Reg. {e.registration_number}</small></>}</td>
            <td>{formLabel(e.legal_form)}</td><td>{e.jurisdiction_country}{e.jurisdiction_region ? ` · ${e.jurisdiction_region}` : ''}</td>
            <td>{revealed[e.id] ?? e.tax_id_masked ?? <span className="muted">—</span>}{e.tax_id_masked && !revealed[e.id] && <> <button className="btn-link" onClick={() => reveal(e.id)}>Reveal</button></>}</td>
            <td>{e.functional_currency} · FY from {MONTHS[e.fiscal_year_start_month - 1]}</td>
            <td>{e.brands.length ? e.brands.map((b: any) => b.name).join(', ') : <span className="muted">none</span>}</td>
            <td><small>{e.payments} payments · {e.journal_entries} entries</small></td>
            <td><Badge tone={e.status === 'active' ? 'ok' : 'muted'}>{e.status}</Badge></td>
            <td><button className="btn sm btn-ghost" onClick={() => run(() => api(`/portfolio/entities/${e.id}`, { method: 'PATCH', body: { status: e.status === 'active' ? 'inactive' : 'active' } }), e.status === 'active' ? 'Entity deactivated (no new payments)' : 'Entity reactivated')}>{e.status === 'active' ? 'Deactivate' : 'Reactivate'}</button></td>
          </tr>)}</tbody></table>}
      </Panel>
    </>
  );
}

function Brands({ entities, run }: { entities: any[]; run: Run }) {
  const biz = useLoad<any[]>(() => api('/portfolio/businesses'));
  const assign = (id: string, entityId: string) => run(async () => { await api(`/portfolio/businesses/${id}/entity`, { method: 'PUT', body: { legal_entity_id: entityId || null } }); biz.reload(); },
    'Operating entity updated. Earlier payments and journal entries stay in the book they were recorded in.');
  return (
    <Panel title="Brands and their operating legal entity">
      <p className="muted small">A brand (business identity) is operated by a legal entity. New payments for the brand post into that entity's book. Changing the assignment never moves past records.</p>
      {!biz.data ? <p className="muted">Loading…</p> : <table className="table"><thead><tr><th>Brand / business</th><th>Vertical</th><th>Operated by</th></tr></thead>
        <tbody>{biz.data.map((b) => <tr key={b.id}><td><b>{b.name}</b></td><td>{b.vertical}</td>
          <td><select aria-label={`Operating entity for ${b.name}`} value={b.legal_entity_id ?? ''} onChange={(e) => assign(b.id, e.target.value)}>
            <option value="">— not assigned (general book) —</option>
            {entities.filter((e) => e.status === 'active' || e.id === b.legal_entity_id).map((e) => <option key={e.id} value={e.id}>{e.legal_name}</option>)}</select></td></tr>)}</tbody></table>}
    </Panel>
  );
}

function Ownership({ entities, run }: { entities: any[]; run: Run }) {
  const rels = useLoad<any[]>(() => api('/portfolio/relationships'));
  const [f, setF] = useState({ parent_entity_id: '', child_entity_id: '', kind: 'owns', ownership_pct: '', effective_from: localToday(), notes: '' });
  const add = () => run(async () => {
    await api('/portfolio/relationships', { body: { parent_entity_id: f.parent_entity_id, child_entity_id: f.child_entity_id, kind: f.kind, ownership_pct: f.kind === 'owns' ? Number(f.ownership_pct) : null, effective_from: f.effective_from, ...(f.notes ? { notes: f.notes } : {}) } });
    setF({ ...f, child_entity_id: '', ownership_pct: '', notes: '' }); rels.reload();
  }, 'Relationship recorded');
  const end = (id: string) => { const d = prompt('End date (YYYY-MM-DD)', localToday()); if (d) void run(async () => { await api(`/portfolio/relationships/${id}/end`, { body: { effective_to: d } }); rels.reload(); }, 'Relationship ended (kept in history)'); };
  const opts = entities.map((e) => <option key={e.id} value={e.id}>{e.legal_name}</option>);
  return (
    <Panel title="Ownership, control and management">
      <p className="muted small">Relationships have effective dates and are never deleted. Recorded ownership of an entity cannot exceed 100 %, and ownership/control cannot form a cycle.</p>
      {entities.length < 2 ? <Empty>Add at least two legal entities first.</Empty> : <div className="form-grid">
        <Field label="Parent entity"><select value={f.parent_entity_id} onChange={(e) => setF({ ...f, parent_entity_id: e.target.value })}><option value="">—</option>{opts}</select></Field>
        <Field label="Relationship"><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="owns">owns</option><option value="controls">controls</option><option value="manages">manages</option></select></Field>
        <Field label="Child entity"><select value={f.child_entity_id} onChange={(e) => setF({ ...f, child_entity_id: e.target.value })}><option value="">—</option>{opts}</select></Field>
        {f.kind === 'owns' && <Field label="Ownership %"><input inputMode="decimal" value={f.ownership_pct} onChange={(e) => setF({ ...f, ownership_pct: e.target.value })} placeholder="e.g. 100" /></Field>}
        <Field label="Effective from"><input type="date" value={f.effective_from} onChange={(e) => setF({ ...f, effective_from: e.target.value })} /></Field>
        <Field label="Notes"><input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <div><button className="btn btn-gold" disabled={!f.parent_entity_id || !f.child_entity_id || (f.kind === 'owns' && !f.ownership_pct)} onClick={add}>Record relationship</button></div>
      </div>}
      {rels.data?.length === 0 ? <Empty>No relationships recorded.</Empty> : <table className="table"><thead><tr><th>Parent</th><th>Relationship</th><th>Child</th><th>From</th><th>To</th><th /></tr></thead>
        <tbody>{rels.data?.map((r) => <tr key={r.id}><td>{r.parent_name}</td><td>{r.kind}{r.kind === 'owns' && ` ${Number(r.ownership_pct)} %`}</td><td>{r.child_name}</td>
          <td>{String(r.effective_from).slice(0, 10)}</td><td>{r.effective_to ? String(r.effective_to).slice(0, 10) : <Badge tone={r.active ? 'ok' : 'muted'}>{r.active ? 'current' : 'future'}</Badge>}</td>
          <td>{!r.effective_to && <button className="btn sm btn-ghost" onClick={() => end(r.id)}>End</button>}</td></tr>)}</tbody></table>}
    </Panel>
  );
}

function Access({ entities, run }: { entities: any[]; run: Run }) {
  const grants = useLoad<any[]>(() => api('/portfolio/access'));
  const users = useLoad<any[]>(() => api('/tenant/users'));
  const [f, setF] = useState({ user_id: '', legal_entity_id: '', access: 'read', purpose: '' });
  const add = () => run(async () => { await api('/portfolio/access', { body: f }); setF({ ...f, user_id: '', purpose: '' }); grants.reload(); }, 'Access granted. That user now sees only the entities granted to them.');
  const revoke = (id: string) => run(async () => { await api(`/portfolio/access/${id}/revoke`, { body: {} }); grants.reload(); }, 'Access revoked (kept in history)');
  const active = (grants.data ?? []).filter((g) => !g.revoked_at); const past = (grants.data ?? []).filter((g) => g.revoked_at);
  return (
    <Panel title="Finance access by legal entity">
      <p className="muted small">For accountants, auditors or entity staff. Once a user has any grant, their finance access is limited to the granted entities' books (never the unassigned general book). "Read" allows viewing; "Post" also allows recording payments and entries — their role must still allow it. Users without grants keep the access their role gives them.</p>
      <div className="form-grid">
        <Field label="User"><select value={f.user_id} onChange={(e) => setF({ ...f, user_id: e.target.value })}><option value="">—</option>{(users.data ?? []).filter((u) => u.status === 'active').map((u) => <option key={u.id} value={u.id}>{u.display_name} · {u.email}</option>)}</select></Field>
        <Field label="Legal entity"><select value={f.legal_entity_id} onChange={(e) => setF({ ...f, legal_entity_id: e.target.value })}><option value="">—</option>{entities.map((e) => <option key={e.id} value={e.id}>{e.legal_name}</option>)}</select></Field>
        <Field label="Access"><select value={f.access} onChange={(e) => setF({ ...f, access: e.target.value })}><option value="read">Read</option><option value="post">Post</option></select></Field>
        <Field label="Purpose (recorded)"><input value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} placeholder="e.g. External CPA — 2026 year-end" /></Field>
        <div><button className="btn btn-gold" disabled={!f.user_id || !f.legal_entity_id || f.purpose.trim().length < 3} onClick={add}>Grant access</button></div>
      </div>
      {active.length === 0 ? <Empty>No entity-scoped users.</Empty> : <table className="table"><thead><tr><th>User</th><th>Entity</th><th>Access</th><th>Purpose</th><th>Granted</th><th /></tr></thead>
        <tbody>{active.map((g) => <tr key={g.id}><td>{g.user_name}<br /><small className="muted">{g.user_email}</small></td><td>{g.entity_name}</td><td><Badge tone={g.access === 'post' ? 'warn' : 'cyan'}>{g.access}</Badge></td><td>{g.purpose}</td>
          <td><small>{when(g.granted_at)} by {g.granted_by_name}</small></td><td><button className="btn sm btn-ghost" onClick={() => revoke(g.id)}>Revoke</button></td></tr>)}</tbody></table>}
      {past.length > 0 && <details><summary>Revoked grants ({past.length})</summary><table className="table compact"><tbody>{past.map((g) => <tr key={g.id}><td>{g.user_name}</td><td>{g.entity_name}</td><td>{g.access}</td><td><small>revoked {when(g.revoked_at)} by {g.revoked_by_name}</small></td></tr>)}</tbody></table></details>}
    </Panel>
  );
}

function Profitability() {
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const q = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString();
  const p = useLoad<any>(() => api(`/portfolio/profitability${q ? `?${q}` : ''}`), [q]);
  const pct = (v: number | null) => (v == null ? '—' : `${v} %`);
  return (
    <>
      <Panel title="Profitability by entity and brand" actions={<div className="row"><input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} /><input type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} /></div>}>
        <ErrorNote error={p.error} />
        {!p.data ? <p className="muted">Loading…</p> : <>
          <p className="note small">{p.data.basis}</p>
          {p.data.lines.length === 0 ? <Empty>No revenue or expenses in this period.</Empty> : <table className="table"><thead><tr><th>Legal entity</th><th>Brand</th><th>Vertical</th><th className="num">Revenue</th><th className="num">Expenses</th><th className="num">Net</th><th className="num">Margin</th></tr></thead>
            <tbody>{p.data.lines.map((l: any, i: number) => <tr key={i}><td>{l.entity_name}</td><td>{l.business_name}</td><td>{l.vertical}</td>
              <td className="num">{money(l.revenue_minor, l.currency)}</td><td className="num">{money(l.expenses_minor, l.currency)}</td><td className="num">{money(l.net_minor, l.currency)}</td><td className="num">{pct(l.margin_pct)}</td></tr>)}</tbody></table>}
        </>}
      </Panel>
      {p.data?.by_vertical?.length > 0 && <Panel title="By vertical">
        <table className="table"><thead><tr><th>Vertical</th><th>Currency</th><th className="num">Revenue</th><th className="num">Expenses</th><th className="num">Net</th><th className="num">Margin</th></tr></thead>
          <tbody>{p.data.by_vertical.map((v: any) => <tr key={`${v.vertical}|${v.currency}`}><td>{v.vertical}</td><td>{v.currency}</td><td className="num">{money(v.revenue_minor, v.currency)}</td><td className="num">{money(v.expenses_minor, v.currency)}</td><td className="num">{money(v.net_minor, v.currency)}</td><td className="num">{pct(v.margin_pct)}</td></tr>)}</tbody></table>
      </Panel>}
    </>
  );
}

function Books({ entities }: { entities: any[] }) {
  const [id, setId] = useState(entities[0]?.id ?? '');
  const b = useLoad<any>(() => (id ? api(`/portfolio/entities/${id}/books`) : Promise.resolve(null)), [id]);
  const cur = b.data?.currency ?? 'USD';
  return (
    <Panel title="Entity books" actions={<select aria-label="Legal entity" value={id} onChange={(e) => setId(e.target.value)}><option value="">—</option>{entities.map((e) => <option key={e.id} value={e.id}>{e.legal_name}</option>)}</select>}>
      {!id ? <Empty>Choose a legal entity.</Empty> : !b.data ? <p className="muted">Loading…</p> : <>
        <p className="small">Book currency <b>{cur}</b> · trial balance <Badge tone={b.data.trial_balance.balanced ? 'ok' : 'bad'}>{b.data.trial_balance.balanced ? 'balanced' : 'NOT balanced'}</Badge></p>
        <div className="row wrap">{(['revenue_minor', 'expenses_minor', 'net_income_minor', 'assets_minor', 'liabilities_minor'] as const).map((k) => <span key={k} className="chip">{k.replace('_minor', '').replace('_', ' ')}: <b>{money(b.data.totals[k], cur)}</b></span>)}</div>
        <table className="table compact"><thead><tr><th>Account</th><th>Type</th><th className="num">Debits</th><th className="num">Credits</th><th className="num">Balance</th></tr></thead>
          <tbody>{b.data.accounts.map((a: any) => <tr key={a.code}><td>{a.code} {a.name}</td><td>{a.type}</td><td className="num">{money(a.debit_minor, cur)}</td><td className="num">{money(a.credit_minor, cur)}</td><td className="num">{money(a.balance_minor, cur)}</td></tr>)}</tbody></table>
      </>}
    </Panel>
  );
}

function Consolidated() {
  const c = useLoad<any>(() => api('/portfolio/consolidated'));
  if (!c.data) return <Panel title="Consolidated view"><p className="muted">Loading…</p><ErrorNote error={c.error} /></Panel>;
  const { books, by_currency, intercompany, basis } = c.data;
  return (
    <>
      <Panel title="Consolidated portfolio view (derived)"><p className="note small">{basis}</p>
        <table className="table"><thead><tr><th>Currency</th><th>Books</th><th className="num">Revenue</th><th className="num">Expenses</th><th className="num">Net income</th><th className="num">Assets</th><th className="num">Liabilities</th></tr></thead>
          <tbody>{Object.entries(by_currency).map(([cur, t]: [string, any]) => <tr key={cur}><td><b>{cur}</b></td><td>{t.books}</td><td className="num">{money(t.revenue_minor, cur)}</td><td className="num">{money(t.expenses_minor, cur)}</td><td className="num">{money(t.net_income_minor, cur)}</td><td className="num">{money(t.assets_minor, cur)}</td><td className="num">{money(t.liabilities_minor, cur)}</td></tr>)}</tbody></table>
      </Panel>
      <Panel title="By legal entity">
        <table className="table"><thead><tr><th>Book</th><th>Currency</th><th className="num">Revenue</th><th className="num">Expenses</th><th className="num">Net income</th></tr></thead>
          <tbody>{books.map((b: any) => <tr key={b.legal_entity_id ?? 'general'}><td>{b.name}</td><td>{b.currency}</td><td className="num">{money(b.totals.revenue_minor, b.currency)}</td><td className="num">{money(b.totals.expenses_minor, b.currency)}</td><td className="num">{money(b.totals.net_income_minor, b.currency)}</td></tr>)}</tbody></table>
      </Panel>
      <Panel title="Intercompany payments (shown separately, not eliminated)">
        {intercompany.payments.length === 0 ? <Empty>No intercompany payments recorded.</Empty> : <table className="table compact"><thead><tr><th>Date</th><th>From book</th><th>Counterparty entity</th><th>Reference</th><th>State</th><th className="num">Amount</th></tr></thead>
          <tbody>{intercompany.payments.map((p: any) => <tr key={p.id}><td>{when(p.created_at)}</td><td>{p.entity_name ?? 'General book'}</td><td>{p.counterparty_entity_name}</td><td>{p.reference}</td><td>{p.state}</td><td className="num">{money(p.amount_minor, p.currency)}</td></tr>)}</tbody></table>}
      </Panel>
    </>
  );
}
