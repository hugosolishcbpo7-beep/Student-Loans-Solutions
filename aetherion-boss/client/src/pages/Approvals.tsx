import { useState } from 'react';
import { api, when } from '../api';
import { Badge, Empty, ErrorNote, PageHeader, Panel, statusTone, useLoad } from '../components/ui';

export default function Approvals() {
  const list = useLoad(() => api('/approvals'));
  const [err, setErr] = useState<unknown>(null);
  const decide = async (id: string, decision: 'approved' | 'rejected') => {
    const reason = decision === 'rejected' ? prompt('Reason for rejection') ?? '' : undefined;
    setErr(null); try { await api(`/approvals/${id}/decide`, { body: { decision, reason } }); list.reload(); } catch (e) { setErr(e); }
  };
  return (
    <div>
      <PageHeader glyph="emblem" title="Approvals" subtitle="Phoenix authority: consequential actions by people, workflows and Sun Studio agents wait here for a human decision" />
      <ErrorNote error={err} />
      <Panel>{list.data?.length === 0 ? <Empty>Nothing waiting.</Empty> : list.data?.map((a: any) => <div key={a.id} className="approval">
        <div className="row wrap"><Badge tone={statusTone(a.status)}>{a.status}</Badge><Badge tone="gold">{a.kind}</Badge><b>{a.summary}</b><span className="muted">requested by {a.requested_by_type} {a.requested_by_type === 'agent' ? a.requested_by : ''} · {when(a.created_at)}</span></div>
        {a.status === 'pending' ? <div className="row"><button className="btn btn-gold sm" onClick={() => decide(a.id, 'approved')}>Approve</button><button className="btn sm btn-ghost" onClick={() => decide(a.id, 'rejected')}>Reject</button></div>
          : <small className="muted">decided {when(a.decided_at)}{a.reason ? ` · ${a.reason}` : ''}</small>}
      </div>)}</Panel>
    </div>
  );
}
