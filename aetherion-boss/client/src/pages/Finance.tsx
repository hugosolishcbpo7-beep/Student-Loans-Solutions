import { useState } from 'react';
import { api, money, when } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, PageHeader, Panel, Stat, statusTone, useLoad } from '../components/ui';

export default function Finance() {
  const { can } = useApp();
  const accounts = useLoad(() => api('/finance/accounts'));
  const entries = useLoad(() => api('/finance/entries'));
  const payments = useLoad(() => api('/finance/payments'));
  const recon = useLoad(() => api('/finance/reconciliation'));
  const [err, setErr] = useState<unknown>(null); const [msg, setMsg] = useState<string | null>(null);
  const reloadAll = () => { accounts.reload(); entries.reload(); payments.reload(); recon.reload(); };
  const transition = async (id: string, to: string) => {
    setErr(null); setMsg(null);
    try { const r = await api(`/finance/payments/${id}/transition`, { body: { to } }); if (r.pending_approval) setMsg(`“${to}” requires approval — request sent to the approvals inbox.`); reloadAll(); } catch (e) { setErr(e); }
  };
  return (
    <div>
      <PageHeader glyph="ledger" title="Finance & Payments" subtitle="Double-entry ledger and payment records. These are internal records: no money moves through any bank or card network from here." />
      {recon.data && <div className="stat-grid wide">
        <Stat label="Trial balance" value={<Badge tone={recon.data.trial_balance_balanced ? 'ok' : 'bad'}>{recon.data.trial_balance_balanced ? 'balanced' : 'UNBALANCED'}</Badge>} hint={`${money(recon.data.total_debits_minor)} Dr / ${money(recon.data.total_credits_minor)} Cr`} />
        <Stat label="Payment events checked" value={recon.data.payment_events_checked} />
        <Stat label="Missing postings" value={recon.data.missing_postings.length} tone={recon.data.missing_postings.length ? 'bad' : undefined} />
      </div>}
      <ErrorNote error={err} />{msg && <div className="note">{msg}</div>}
      <div className="grid-2">
        <Panel title="Accounts">
          <table className="table compact"><thead><tr><th>Code</th><th>Account</th><th>Type</th><th className="num">Balance</th></tr></thead>
            <tbody>{accounts.data?.map((a: any) => <tr key={a.code}><td>{a.code}</td><td>{a.name}</td><td>{a.type}</td><td className="num">{money(a.balance_minor, a.currency)}</td></tr>)}</tbody></table>
        </Panel>
        {can('finance.post') && <EntryForm accounts={accounts.data ?? []} onDone={reloadAll} />}
      </div>
      <Panel title="Payment records">
        {can('finance.post') && <PaymentForm onDone={reloadAll} />}
        {payments.data?.length === 0 ? <Empty>No payment records.</Empty> : <table className="table"><thead><tr><th>Reference</th><th>Direction</th><th>Counterparty</th><th className="num">Amount</th><th>State</th><th>History</th><th>Actions</th></tr></thead>
          <tbody>{payments.data?.map((p: any) => <tr key={p.id}><td>{p.reference}<br /><small className="muted">network: {p.external_network === 'none' ? 'none (internal record)' : p.external_network}</small></td><td>{p.direction}</td><td>{p.counterparty}</td><td className="num">{money(p.amount_minor, p.currency)}</td>
            <td><Badge tone={statusTone(p.state)}>{p.state}</Badge></td><td><small>{p.events?.map((e: any) => e.to_state).join(' → ')}</small></td>
            <td className="row wrap">{can('finance.post') && p.allowed_transitions.map((t: string) => <button key={t} className={`btn sm ${p.approval_required.includes(t) ? 'btn-warn' : ''}`} onClick={() => transition(p.id, t)}>{t}{p.approval_required.includes(t) ? ' ⚑' : ''}</button>)}</td></tr>)}</tbody></table>}
        <p className="muted small">⚑ refund, reversal and payout require finance approval.</p>
      </Panel>
      <Panel title="Journal">
        {entries.data?.map((e: any) => <div key={e.id} className="journal">
          <div className="row wrap"><b>{e.memo}</b><small className="muted">{e.period} · {when(e.posted_at)}</small>{e.reversal_of && <Badge tone="warn">reversal</Badge>}{e.reversed && <Badge>reversed</Badge>}
            {can('finance.approve') && !e.reversed && !e.reversal_of && <button className="btn sm btn-ghost" onClick={() => api(`/finance/entries/${e.id}/reverse`, { body: {} }).then(reloadAll).catch(setErr)}>Reverse</button>}</div>
          <table className="table compact"><tbody>{e.lines?.map((l: any, i: number) => <tr key={i}><td>{l.code} {l.name}</td><td className="num">{l.debit_minor ? money(l.debit_minor) : ''}</td><td className="num">{l.credit_minor ? money(l.credit_minor) : ''}</td></tr>)}</tbody></table>
        </div>)}
      </Panel>
    </div>
  );
}

function EntryForm({ accounts, onDone }: { accounts: any[]; onDone: () => void }) {
  const [memo, setMemo] = useState(''); const [lines, setLines] = useState([{ account_code: '', side: 'debit', amount: '' }, { account_code: '', side: 'credit', amount: '' }]); const [err, setErr] = useState<unknown>(null);
  const toMinor = (s: string) => Math.round(Number(s) * 100);
  const d = lines.filter((l) => l.side === 'debit').reduce((s, l) => s + (toMinor(l.amount) || 0), 0), c = lines.filter((l) => l.side === 'credit').reduce((s, l) => s + (toMinor(l.amount) || 0), 0);
  const post = async () => { setErr(null); try { await api('/finance/entries', { body: { memo, lines: lines.map((l) => ({ account_code: l.account_code, [`${l.side}_minor`]: toMinor(l.amount) })) } }); setMemo(''); setLines(lines.map((l) => ({ ...l, amount: '' }))); onDone(); } catch (e) { setErr(e); } };
  return <Panel title="Post journal entry">
    <Field label="Memo"><input value={memo} onChange={(e) => setMemo(e.target.value)} /></Field>
    {lines.map((l, i) => <div key={i} className="row">
      <select aria-label="Account" value={l.account_code} onChange={(e) => { const x = [...lines]; x[i] = { ...l, account_code: e.target.value }; setLines(x); }}><option value="">Account…</option>{accounts.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}</select>
      <select aria-label="Debit or credit" value={l.side} onChange={(e) => { const x = [...lines]; x[i] = { ...l, side: e.target.value }; setLines(x); }}><option value="debit">Debit</option><option value="credit">Credit</option></select>
      <input type="number" step="0.01" min="0" placeholder="0.00" value={l.amount} onChange={(e) => { const x = [...lines]; x[i] = { ...l, amount: e.target.value }; setLines(x); }} />
    </div>)}
    <div className="row"><button className="btn btn-ghost sm" onClick={() => setLines([...lines, { account_code: '', side: 'debit', amount: '' }])}>+ line</button>
      <span className={d === c && d > 0 ? 'ok-text' : 'err'}>Dr {money(d)} · Cr {money(c)}</span>
      <button className="btn btn-gold" disabled={!memo || d !== c || d <= 0} onClick={post}>Post</button></div>
    <ErrorNote error={err} />
  </Panel>;
}

function PaymentForm({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ reference: '', direction: 'inbound', amount: '', currency: 'USD', counterparty: '', legal_entity_id: '', counterparty_entity_id: '' }); const [err, setErr] = useState<unknown>(null);
  const entities = useLoad<any[]>(() => api<any[]>('/portfolio/entity-options').catch(() => []));
  const active = (entities.data ?? []).filter((e) => e.status === 'active');
  const create = async () => { setErr(null); try { await api('/finance/payments', { body: { reference: f.reference, direction: f.direction, amount_minor: Math.round(Number(f.amount) * 100), currency: f.currency, counterparty: f.counterparty, idempotency_key: crypto.randomUUID(),
    legal_entity_id: f.legal_entity_id || null, counterparty_entity_id: f.counterparty_entity_id || null } }); setF({ ...f, reference: '', amount: '', counterparty: '', counterparty_entity_id: '' }); onDone(); } catch (e) { setErr(e); } };
  return <div className="row wrap">
    {active.length > 0 && <select aria-label="Book (legal entity)" value={f.legal_entity_id} onChange={(e) => { const ent = active.find((x) => x.id === e.target.value); setF({ ...f, legal_entity_id: e.target.value, currency: ent ? ent.functional_currency : f.currency, counterparty_entity_id: '' }); }}>
      <option value="">General book</option>{active.map((e) => <option key={e.id} value={e.id}>{e.legal_name} ({e.functional_currency})</option>)}</select>}
    <input placeholder="Reference (e.g. INV-1001)" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
    <select aria-label="Direction" value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}><option>inbound</option><option>outbound</option></select>
    <input type="number" step="0.01" placeholder="Amount" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
    <input style={{ width: 70 }} value={f.currency} maxLength={3} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} aria-label="Currency" />
    <input placeholder="Counterparty" value={f.counterparty} onChange={(e) => setF({ ...f, counterparty: e.target.value })} />
    {active.length > 1 && <select aria-label="Intercompany with" value={f.counterparty_entity_id} onChange={(e) => setF({ ...f, counterparty_entity_id: e.target.value })}>
      <option value="">Not intercompany</option>{active.filter((e) => e.id !== f.legal_entity_id).map((e) => <option key={e.id} value={e.id}>Intercompany with {e.legal_name}</option>)}</select>}
    <button className="btn btn-gold" disabled={!f.reference || !f.amount || !f.counterparty} onClick={create}>Record payment</button>
    <ErrorNote error={err} />
  </div>;
}
