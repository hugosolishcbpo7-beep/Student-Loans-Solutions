/**
 * Invoices & bills per legal entity (blueprint §5.1): customer invoices and credit notes, supplier bills and vendor
 * credits, receipts and bill payments, and an aging report. Each document belongs to one legal entity's book.
 */
import { useMemo, useState } from 'react';
import { api, download, money, when } from '../api';
import { deliveryText } from '../agreementStatus';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, PageHeader, Panel, useLoad } from '../components/ui';

type Dir = 'receivable' | 'payable';
type Line = { description: string; quantity: string; unit_price: string; tax_pct: string };
const blankLine = (): Line => ({ description: '', quantity: '1', unit_price: '', tax_pct: '0' });
const toMinor = (v: string) => Math.round(Number(v || 0) * 100);
const lineBody = (l: Line) => ({ description: l.description.trim(), quantity: Number(l.quantity), unit_price_minor: toMinor(l.unit_price), tax_rate_bp: Math.round(Number(l.tax_pct || 0) * 100), ...(Number(l.tax_pct) ? { tax_label: 'Tax' } : {}) });
const preview = (ls: Line[]) => ls.reduce((s, l) => { const sub = Math.round(Number(l.quantity || 0) * toMinor(l.unit_price)); const tax = Math.round(sub * Math.round(Number(l.tax_pct || 0) * 100) / 10_000); return { sub: s.sub + sub, tax: s.tax + tax }; }, { sub: 0, tax: 0 });
const day = (d?: string | null) => (d ? String(d).slice(0, 10) : '—');
const statusTone = (i: any) => i.status === 'void' ? 'muted' : i.status === 'draft' ? 'gold' : i.kind === 'credit_note' ? 'cyan' : i.open_minor === 0 ? 'ok' : 'warn';
const statusText = (i: any) => i.status === 'issued' && i.kind === 'invoice' ? (i.open_minor === 0 ? 'paid' : Number(i.paid_minor) + Number(i.credited_minor) > 0 ? 'part paid' : 'open') : i.status;

export default function Invoices() {
  const [tab, setTab] = useState<'receivable' | 'payable' | 'aging'>('receivable');
  return (
    <div>
      <PageHeader glyph="ledger" title="Invoices & bills" subtitle="Customer invoices and supplier bills per legal entity. Issued documents are numbered, posted to the entity's books and locked." />
      <div className="tabs" role="tablist">{([['receivable', 'Customer invoices'], ['payable', 'Supplier bills'], ['aging', 'Aging']] as const).map(([k, l]) =>
        <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'aging' ? <Aging /> : <List key={tab} direction={tab} />}
    </div>
  );
}

function List({ direction }: { direction: Dir }) {
  const { can } = useApp();
  const docs = useLoad<any[]>(() => api(`/finance/invoices?direction=${direction}`), [direction]);
  const [creating, setCreating] = useState(false); const [open, setOpen] = useState<string | null>(null);
  const word = direction === 'receivable' ? 'invoice' : 'bill';
  return (
    <>
      <Panel title={direction === 'receivable' ? 'Customer invoices' : 'Supplier bills'} actions={can('finance.post') && <button className="btn sm btn-gold" onClick={() => setCreating(!creating)}>{creating ? 'Cancel' : `+ New ${word}`}</button>}>
        {creating && <DraftForm direction={direction} onDone={(id) => { setCreating(false); docs.reload(); if (id) setOpen(id); }} />}
        <ErrorNote error={docs.error} />
        {docs.data?.length === 0 ? <Empty>No {word}s yet.</Empty> : <table className="table"><thead><tr><th>Number</th><th>{direction === 'receivable' ? 'Customer' : 'Supplier'}</th><th>Legal entity</th><th>Issued</th><th>Due</th><th className="num">Total</th><th className="num">Open</th><th>Status</th></tr></thead>
          <tbody>{docs.data?.map((i) => <tr key={i.id} className="clickable" onClick={() => setOpen(i.id)}>
            <td>{i.number ?? <span className="muted">draft</span>}{i.kind === 'credit_note' && <small className="muted"> credit</small>}</td><td>{i.counterparty_name}</td><td>{i.entity_name}</td>
            <td>{day(i.issue_date)}</td><td>{day(i.due_date)}</td><td className="num">{money(i.kind === 'credit_note' ? -i.total_minor : i.total_minor, i.currency)}</td>
            <td className="num">{i.kind === 'invoice' && i.status === 'issued' ? money(i.open_minor, i.currency) : '—'}</td><td><Badge tone={statusTone(i)}>{statusText(i)}</Badge></td></tr>)}</tbody></table>}
      </Panel>
      {open && <Drawer id={open} onClose={() => { setOpen(null); docs.reload(); }} onOpen={setOpen} />}
    </>
  );
}

function LinesEditor({ lines, setLines, currency }: { lines: Line[]; setLines: (l: Line[]) => void; currency: string }) {
  const t = preview(lines);
  const set = (i: number, k: keyof Line, v: string) => { const x = [...lines]; x[i] = { ...x[i], [k]: v }; setLines(x); };
  return (
    <div>
      <table className="table compact"><thead><tr><th>Description</th><th>Qty</th><th>Unit price</th><th>Tax %</th><th /></tr></thead>
        <tbody>{lines.map((l, i) => <tr key={i}>
          <td><input aria-label={`Line ${i + 1} description`} value={l.description} onChange={(e) => set(i, 'description', e.target.value)} /></td>
          <td><input aria-label={`Line ${i + 1} quantity`} inputMode="decimal" style={{ width: 70 }} value={l.quantity} onChange={(e) => set(i, 'quantity', e.target.value)} /></td>
          <td><input aria-label={`Line ${i + 1} unit price`} inputMode="decimal" style={{ width: 110 }} placeholder="0.00" value={l.unit_price} onChange={(e) => set(i, 'unit_price', e.target.value)} /></td>
          <td><input aria-label={`Line ${i + 1} tax percent`} inputMode="decimal" style={{ width: 70 }} value={l.tax_pct} onChange={(e) => set(i, 'tax_pct', e.target.value)} /></td>
          <td>{lines.length > 1 && <button className="btn btn-ghost sm" aria-label="Remove line" onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button>}</td></tr>)}</tbody></table>
      <div className="row between"><button className="btn sm" onClick={() => setLines([...lines, blankLine()])}>+ Line</button>
        <span className="small">Subtotal {money(t.sub, currency)} · Tax {money(t.tax, currency)} · <b>Total {money(t.sub + t.tax, currency)}</b></span></div>
    </div>
  );
}

function DraftForm({ direction, onDone }: { direction: Dir; onDone: (id?: string) => void }) {
  const ents = useLoad<any[]>(() => api('/portfolio/entity-options'));
  const usable = (ents.data ?? []).filter((e) => e.status === 'active' && e.can_post);
  const [f, setF] = useState({ legal_entity_id: '', counterparty_name: '', counterparty_email: '', due_date: '', notes: '' });
  const [lines, setLines] = useState<Line[]>([blankLine()]); const [err, setErr] = useState<unknown>(null);
  const entityId = f.legal_entity_id || usable[0]?.id || '';
  const currency = usable.find((e) => e.id === entityId)?.functional_currency ?? 'USD';
  const save = async () => {
    setErr(null);
    try {
      const r = await api<any>('/finance/invoices', { body: { direction, legal_entity_id: entityId, counterparty_name: f.counterparty_name, ...(f.counterparty_email ? { counterparty_email: f.counterparty_email } : {}),
        ...(f.due_date ? { due_date: f.due_date } : {}), ...(f.notes ? { notes: f.notes } : {}), lines: lines.map(lineBody) } });
      onDone(r.id);
    } catch (e) { setErr(e); }
  };
  if (ents.data && usable.length === 0) return <p className="note">You need a legal entity you can post in. Add one under Portfolio & Entities.</p>;
  return (
    <div className="stack">
      <div className="form-grid">
        <Field label="Legal entity (book)"><select value={entityId} onChange={(e) => setF({ ...f, legal_entity_id: e.target.value })}>{usable.map((e) => <option key={e.id} value={e.id}>{e.legal_name} ({e.functional_currency})</option>)}</select></Field>
        <Field label={direction === 'receivable' ? 'Customer name *' : 'Supplier name *'}><input value={f.counterparty_name} onChange={(e) => setF({ ...f, counterparty_name: e.target.value })} /></Field>
        <Field label="Email"><input type="email" value={f.counterparty_email} onChange={(e) => setF({ ...f, counterparty_email: e.target.value })} /></Field>
        <Field label="Due date"><input type="date" value={f.due_date} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
        <Field label="Notes"><input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
      <LinesEditor lines={lines} setLines={setLines} currency={currency} />
      <ErrorNote error={err} />
      <div><button className="btn btn-gold" disabled={!entityId || !f.counterparty_name.trim() || lines.some((l) => !l.description.trim() || !(Number(l.quantity) > 0))} onClick={save}>Save draft</button>
        <small className="muted"> Nothing is posted to the books until you issue it.</small></div>
    </div>
  );
}

function Drawer({ id, onClose, onOpen }: { id: string; onClose: () => void; onOpen: (id: string) => void }) {
  const { can } = useApp();
  const d = useLoad<any>(() => api(`/finance/invoices/${id}`), [id]);
  const [err, setErr] = useState<unknown>(null); const [msg, setMsg] = useState<string | null>(null);
  const [amount, setAmount] = useState(''); const [ref, setRef] = useState('');
  const [crediting, setCrediting] = useState(false); const [creditLines, setCreditLines] = useState<Line[]>([blankLine()]);
  const act = async (fn: () => Promise<unknown>, ok: string) => { setErr(null); setMsg(null); try { await fn(); setMsg(ok); d.reload(); } catch (e) { setErr(e); } };
  const i = d.data;
  const cur = i?.currency ?? 'USD';
  const isBill = i?.direction === 'payable';
  const word = useMemo(() => (!i ? '' : i.kind === 'credit_note' ? (isBill ? 'vendor credit' : 'credit note') : isBill ? 'bill' : 'invoice'), [i, isBill]);
  if (!i) return <div className="drawer" role="dialog" aria-label="Invoice"><p>Loading…</p><ErrorNote error={d.error} /></div>;
  return (
    <div className="drawer wide" role="dialog" aria-label={`${word} ${i.number ?? 'draft'}`}>
      <div className="row between"><h2>{i.number ?? `Draft ${word}`}</h2><button className="btn btn-ghost" onClick={onClose}>Close</button></div>
      <p><Badge tone={statusTone(i)}>{statusText(i)}</Badge> {i.counterparty_name}{i.counterparty_email && <small className="muted"> · {i.counterparty_email}</small>}</p>
      <p className="small muted">{i.entity_name} · {cur} · issued {day(i.issue_date)} · due {day(i.due_date)}{i.void_reason && ` · void: ${i.void_reason}`}</p>
      {msg && <p className="ok-text" role="status">{msg}</p>}<ErrorNote error={err} />
      <div className="row wrap"><button className="btn sm" onClick={() => download(`/finance/invoices/${id}/pdf`, `${i.number ?? 'draft-preview'}.pdf`).catch(setErr)}>{i.status === 'draft' ? 'Preview PDF (draft)' : 'Download PDF'}</button>
        {i.document_sha256 && <small className="muted">Stored PDF · SHA-256 {String(i.document_sha256).slice(0, 16)}…</small>}</div>
      {i.status === 'issued' && i.direction === 'receivable' && can('finance.post') && <SendBox id={id} defaultTo={i.counterparty_email ?? ''} label={word} onSent={(t) => { setMsg(t); d.reload(); }} onError={setErr} />}
      {i.deliveries?.length > 0 && <><h4>Email</h4><table className="table compact"><tbody>{i.deliveries.map((m: any) => <tr key={m.id}><td>{when(m.created_at)}</td>
        <td><Badge tone={m.delivery_status === 'delivered' ? 'ok' : m.delivery_status === 'failed' ? 'bad' : 'warn'}>{m.delivery_status}</Badge></td><td><small>{deliveryText(m)}</small></td></tr>)}</tbody></table>
        {i.deliveries.some((m: any) => m.delivery_status === 'queued_external') && <button className="btn sm" onClick={() => d.reload()}>Refresh</button>}</>}
      <table className="table compact"><thead><tr><th>Description</th><th className="num">Qty</th><th className="num">Unit</th><th className="num">Tax</th><th className="num">Amount</th></tr></thead>
        <tbody>{i.lines.map((l: any) => <tr key={l.id}><td>{l.description}</td><td className="num">{Number(l.quantity)}</td><td className="num">{money(l.unit_price_minor, cur)}</td>
          <td className="num">{l.tax_rate_bp ? `${l.tax_rate_bp / 100}% ${money(l.line_tax_minor, cur)}` : '—'}</td><td className="num">{money(l.line_subtotal_minor, cur)}</td></tr>)}</tbody></table>
      <p className="small">Subtotal {money(i.subtotal_minor, cur)} · Tax {money(i.tax_minor, cur)} · <b>Total {money(i.total_minor, cur)}</b>
        {i.kind === 'invoice' && i.status === 'issued' && <> · Credited {money(i.credited_minor, cur)} · {isBill ? 'Paid' : 'Received'} {money(i.paid_minor, cur)} · <b>Open {money(i.open_minor, cur)}</b></>}</p>

      {i.status === 'draft' && can('finance.post') && <div className="row wrap">
        <button className="btn btn-gold" onClick={() => act(() => api(`/finance/invoices/${id}/issue`, { body: {} }), `Issued and posted to ${i.entity_name}'s books`)}>Issue {word}</button>
        <button className="btn btn-ghost" onClick={() => { if (confirm('Delete this draft?')) void act(async () => { await api(`/finance/invoices/${id}`, { method: 'DELETE' }); onClose(); }, 'Draft deleted'); }}>Delete draft</button></div>}

      {i.status === 'issued' && i.kind === 'invoice' && i.open_minor > 0 && can('finance.post') && <Panel title={isBill ? 'Record a payment to the supplier' : 'Record money received'}>
        <div className="row wrap"><input inputMode="decimal" placeholder={`Amount (open ${money(i.open_minor, cur)})`} value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount" />
          <input placeholder="Reference (check no., transfer ID)" value={ref} onChange={(e) => setRef(e.target.value)} aria-label="Reference" />
          <button className="btn btn-gold" disabled={!(Number(amount) > 0) || !ref.trim()} onClick={() => act(async () => { await api(`/finance/invoices/${id}/payments`, { body: { amount_minor: toMinor(amount), reference: ref.trim(), idempotency_key: crypto.randomUUID() } }); setAmount(''); setRef(''); }, 'Payment recorded')}>Record</button></div>
        <small className="muted">Recorded as an internal payment record linked to this {word}; no money moves through any bank from here.</small>
      </Panel>}

      {i.status === 'issued' && i.kind === 'invoice' && can('finance.post') && <div>
        <button className="btn sm" onClick={() => setCrediting(!crediting)}>{crediting ? 'Cancel credit' : isBill ? '+ Vendor credit' : '+ Credit note'}</button>
        {crediting && <div className="stack"><LinesEditor lines={creditLines} setLines={setCreditLines} currency={cur} />
          <button className="btn btn-gold" disabled={creditLines.some((l) => !l.description.trim())} onClick={() => act(async () => { const c = await api<any>(`/finance/invoices/${id}/credit-note`, { body: { lines: creditLines.map(lineBody) } }); setCrediting(false); onOpen(c.id); }, 'Credit draft created — review and issue it')}>Create credit draft</button></div>}
      </div>}

      {i.status === 'issued' && can('finance.approve') && <button className="btn btn-ghost sm" onClick={() => { const r = prompt(`Reason for voiding ${i.number}`); if (r) void act(() => api(`/finance/invoices/${id}/void`, { body: { reason: r } }), 'Voided; a reversing entry was posted'); }}>Void</button>}

      {i.payments.length > 0 && <><h4>Payments</h4><table className="table compact"><tbody>{i.payments.map((p: any) => <tr key={p.id}><td>{when(p.created_at)}</td><td>{p.reference}</td><td><Badge tone="cyan">{p.state}</Badge></td><td className="num">{money(p.amount_minor, cur)}</td></tr>)}</tbody></table></>}
      {i.credit_notes.length > 0 && <><h4>Credits</h4><table className="table compact"><tbody>{i.credit_notes.map((c: any) => <tr key={c.id} className="clickable" onClick={() => onOpen(c.id)}><td>{c.number ?? 'draft'}</td><td>{c.status}</td><td className="num">{money(c.total_minor, cur)}</td></tr>)}</tbody></table></>}
      {i.original_invoice_id && <p className="small"><button className="btn-link" onClick={() => onOpen(i.original_invoice_id)}>Open the original document</button></p>}
      {i.journal_entries.length > 0 && <p className="small muted">Ledger: {i.journal_entries.map((e: any) => e.memo).join(' · ')}</p>}
    </div>
  );
}

function SendBox({ id, defaultTo, label, onSent, onError }: { id: string; defaultTo: string; label: string; onSent: (msg: string) => void; onError: (e: unknown) => void }) {
  const [to, setTo] = useState(defaultTo); const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      const r = await api<any>(`/finance/invoices/${id}/send`, { body: { ...(to ? { to } : {}), ...(message.trim() ? { message: message.trim() } : {}) } });
      onSent(r.delivery === 'queued_external' ? `Emailing the ${label} to ${r.recipient} with the PDF attached — the delivery result appears below.` : 'Email delivery is not configured on this installation, so nothing was sent. Download the PDF and send it another way.');
    } catch (e) { onError(e); } finally { setBusy(false); }
  };
  return <Panel title={`Email this ${label} to the customer`}>
    <div className="row wrap"><input type="email" aria-label="Send to" placeholder="customer@example.com" value={to} onChange={(e) => setTo(e.target.value)} />
      <input aria-label="Message" placeholder="Optional message" value={message} onChange={(e) => setMessage(e.target.value)} style={{ minWidth: 260 }} />
      <button className="btn btn-gold" disabled={busy || !to} onClick={send}>{busy ? 'Sending…' : 'Send with PDF'}</button></div>
    <small className="muted">The stored PDF is attached exactly as issued.</small>
  </Panel>;
}

function Aging() {
  const [direction, setDirection] = useState<Dir>('receivable'); const [asOf, setAsOf] = useState('');
  const a = useLoad<any>(() => api(`/finance/aging?direction=${direction}${asOf ? `&as_of=${asOf}` : ''}`), [direction, asOf]);
  const cols: [string, string][] = [['current', 'Current'], ['1_30', '1–30 days'], ['31_60', '31–60'], ['61_90', '61–90'], ['over_90', 'Over 90']];
  return (
    <Panel title={direction === 'receivable' ? 'Receivables aging' : 'Payables aging'} actions={<div className="row">
      <select aria-label="Direction" value={direction} onChange={(e) => setDirection(e.target.value as Dir)}><option value="receivable">Receivables</option><option value="payable">Payables</option></select>
      <input type="date" aria-label="As of" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></div>}>
      <ErrorNote error={a.error} />
      {!a.data ? <p className="muted">Loading…</p> : a.data.groups.length === 0 ? <Empty>Nothing outstanding as of {a.data.as_of}.</Empty> : <>
        <p className="small muted">As of {a.data.as_of}. Days past the due date; amounts per legal entity and currency, never converted.</p>
        <table className="table"><thead><tr><th>Legal entity</th><th>Currency</th>{cols.map(([, l]) => <th key={l} className="num">{l}</th>)}<th className="num">Total open</th></tr></thead>
          <tbody>{a.data.groups.map((g: any) => <tr key={`${g.legal_entity_id}${g.currency}`}><td>{g.entity_name}</td><td>{g.currency}</td>{cols.map(([k]) => <td key={k} className="num">{money(g[k], g.currency)}</td>)}<td className="num"><b>{money(g.total_open_minor, g.currency)}</b></td></tr>)}</tbody></table>
      </>}
    </Panel>
  );
}
