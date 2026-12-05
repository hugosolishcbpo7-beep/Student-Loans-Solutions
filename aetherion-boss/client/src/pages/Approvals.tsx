import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, when } from '../api';
import { Badge, Empty, ErrorNote, PageHeader, Panel, statusTone, useLoad } from '../components/ui';

export default function Approvals() {
  const list = useLoad(() => api('/approvals'));
  const [params] = useSearchParams(); const focus = params.get('focus'); const nav = useNavigate();
  const [err, setErr] = useState<unknown>(null); const [rejecting, setRejecting] = useState<string | null>(null); const [reason, setReason] = useState(''); const [msg, setMsg] = useState('');
  useEffect(() => { if (focus && list.data) document.getElementById(`approval-${focus}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, [focus, list.data]);
  const decide = async (id: string, decision: 'approved' | 'rejected') => {
    setErr(null); setMsg('');
    try { await api(`/approvals/${id}/decide`, { body: { decision, ...(decision === 'rejected' ? { reason } : {}) } }); setRejecting(null); setReason(''); setMsg(decision === 'approved' ? 'Approved — the action has been carried out.' : 'Rejected.'); list.reload(); }
    catch (e) { setErr(e); }
  };
  return (
    <div>
      <PageHeader glyph="emblem" title="Approvals" subtitle="Phoenix authority: consequential actions by people, workflows and Sun Studio agents wait here for a human decision" />
      {msg && <p className="ok-text" role="status">{msg}</p>}<ErrorNote error={err} />
      <Panel>{list.data?.length === 0 ? <Empty>Nothing waiting.</Empty> : list.data?.map((a: any) => <div key={a.id} id={`approval-${a.id}`} className={`approval ${focus === a.id ? 'focused' : ''}`}>
        <div className="row wrap"><Badge tone={statusTone(a.status)}>{a.status}</Badge><Badge tone="gold">{a.kind}</Badge><b>{a.summary}</b><span className="muted">requested by {a.requested_by_type} · {when(a.created_at)}</span>
          {a.kind === 'case.decision' && a.payload?.case_id && <button className="link small" onClick={() => nav(`/cases?case=${a.payload.case_id}`)}>Open application</button>}</div>
        {a.payload?.reason && <p className="small muted">Requester’s reason: {a.payload.reason}</p>}
        {a.status === 'pending' ? (rejecting === a.id
          ? <div className="row wrap"><input aria-label="Reason for rejection" placeholder="Reason for rejection (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
              <button className="btn sm btn-warn" disabled={reason.trim().length < 3} onClick={() => decide(a.id, 'rejected')}>Confirm rejection</button><button className="btn sm btn-ghost" onClick={() => setRejecting(null)}>Cancel</button></div>
          : <div className="row"><button className="btn btn-gold sm" onClick={() => decide(a.id, 'approved')}>Approve</button><button className="btn sm btn-ghost" onClick={() => { setRejecting(a.id); setReason(''); }}>Reject</button></div>)
          : <small className="muted">decided {when(a.decided_at)}{a.reason ? ` · ${a.reason}` : ''}</small>}
      </div>)}</Panel>
    </div>
  );
}
