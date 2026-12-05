/** CRM portfolio views across all clients: Creditors, Enrollments, Settlements. Rows open the client dashboard. */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, money, when } from '../api';
import { Badge, Empty, ErrorNote, useLoad } from '../components/ui';
import { CrmModuleNav } from './ClientFile';

const VIEWS = { creditors: 'Creditors', enrollments: 'Enrollments', settlements: 'Settlements' } as const;
type ViewKey = keyof typeof VIEWS;
const d10 = (v: any) => (v ? String(v).slice(0, 10) : '—');
const label = (s: string) => (s ?? '').replace(/_/g, ' ');

export default function CRMPortfolio() {
  const { view = 'creditors' } = useParams(); const nav = useNavigate();
  const v = (view in VIEWS ? view : 'creditors') as ViewKey;
  const [status, setStatus] = useState('');
  const data = useLoad(() => api(`/crm/portfolio/${v}${status && v !== 'creditors' ? `?status=${status}` : ''}`), [v, status]);
  const open = (leadId: string) => nav(`/crm/clients/${leadId}`);
  return (
    <div className="slf-portfolio">
      <CrmModuleNav active={VIEWS[v]} />
      <Link className="slf-back" to="/">← BOS Main</Link>
      <div className="slf-card">
        <div className="row between wrap"><h2>{VIEWS[v]}</h2>
          {v !== 'creditors' && <select aria-label="Status filter" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>
            {(v === 'enrollments' ? ['draft', 'active', 'paused', 'completed', 'cancelled'] : ['proposed', 'accepted', 'rejected', 'expired', 'withdrawn']).map((s) => <option key={s} value={s}>{s}</option>)}</select>}</div>
        <ErrorNote error={data.error} />
        {!data.data ? <p className="muted">Loading…</p> : data.data.length === 0 ? <Empty>Nothing here yet.</Empty> : v === 'creditors'
          ? <table className="table"><thead><tr><th>Creditor</th><th>Clients</th><th>Debts</th><th className="num">Open balance</th><th>Negotiating</th><th>Settled</th><th>Avg. reduction</th><th>Validation open</th></tr></thead>
            <tbody>{data.data.map((c: any) => <tr key={c.creditor_name}><td><b>{c.creditor_name}</b></td><td>{c.clients}</td><td>{c.debts}</td><td className="num">{money(c.balance_minor)}</td><td>{c.negotiating}</td><td>{c.settled}</td>
              <td>{c.avg_reduction_pct != null ? `${c.avg_reduction_pct}%` : '—'}</td><td>{c.validation_open || '—'}</td></tr>)}</tbody></table>
          : v === 'enrollments'
          ? <table className="table"><thead><tr><th>Client</th><th>Program</th><th>Status</th><th className="num">Enrolled debt</th><th className="num">Monthly</th><th>Deposits cleared</th><th className="num">Saved</th><th>Next due</th></tr></thead>
            <tbody>{data.data.map((e: any) => <tr key={e.id} className="clickable" onClick={() => open(e.lead_id)}><td><b>{e.client_no}</b> {e.first_name} {e.last_name}</td><td>{label(e.program)}</td>
              <td><Badge tone={e.status === 'active' ? 'ok' : e.status === 'paused' ? 'warn' : 'muted'}>{e.status}</Badge></td><td className="num">{money(e.enrolled_debt_minor)}</td><td className="num">{money(e.monthly_deposit_minor)}</td>
              <td>{e.cleared} / {e.term_months}{e.returned ? <span className="bad-text"> · {e.returned} returned</span> : ''}</td><td className="num">{money(e.saved_minor)}</td><td>{d10(e.next_due)}</td></tr>)}</tbody></table>
          : <table className="table"><thead><tr><th>Client</th><th>Creditor</th><th className="num">Offer</th><th>Reduction</th><th>Terms</th><th>Status</th><th>Created</th></tr></thead>
            <tbody>{data.data.map((o: any) => <tr key={o.id} className="clickable" onClick={() => open(o.lead_id)}><td><b>{o.client_no}</b> {o.first_name} {o.last_name}</td><td>{o.creditor_name}</td>
              <td className="num">{money(o.amount_minor)}</td><td>{Math.round((1 - o.amount_minor / Math.max(1, o.current_balance_minor)) * 100)}%</td>
              <td className="small">{o.installments} × from {d10(o.first_payment_date)}{o.expires_on && ` · expires ${d10(o.expires_on)}`}</td>
              <td><Badge tone={o.status === 'accepted' ? 'ok' : o.status === 'proposed' ? 'gold' : 'muted'}>{o.status}</Badge>{o.fee_minor != null && <small className="muted"> fee {money(o.fee_minor)}</small>}</td><td>{when(o.created_at)}</td></tr>)}</tbody></table>}
      </div>
    </div>
  );
}
