import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, download, money, when } from '../api';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, PageHeader, Panel, Stat, useLoad } from '../components/ui';
import { itemTone, ClientReport } from './BPO';
import { MyLearning } from './Academy';

// ═════════ Employee portal (staff self-service) ═════════
export function EmployeePortal() {
  const me = useLoad(() => api('/portal/employee/me'));
  const [err, setErr] = useState<unknown>(null); const [disp, setDisp] = useState<Record<string, string>>({});
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); me.reload(); } catch (e) { setErr(e); } };
  if (me.error) return <div><PageHeader glyph="portal" title="My workspace" /><ErrorNote error={me.error} /><p className="muted">Ask a supervisor to link your login to an employee record.</p></div>;
  if (!me.data) return null;
  if (me.data.linked === false) return <div><PageHeader glyph="portal" title="My workspace" subtitle="Employee self-service" /><Panel><Empty>Your login is not linked to an employee record, so there are no shifts, queue items or scorecards to show. A supervisor can link you under Workforce Assurance → Employees.</Empty></Panel><MyLearning embedded /></div>;
  const d = me.data; const open = d.open_entry;
  const next = d.shifts.find((s: any) => new Date(s.ends_at) > new Date());
  return (
    <div>
      <PageHeader glyph="portal" title={`Welcome, ${d.employee.full_name.split(' ')[0]}`} subtitle={`${d.employee.title ?? 'Team member'} · employee portal`} />
      <ErrorNote error={err} />
      <div className="stat-grid wide">
        <Stat label="Status" value={open ? <Badge tone="ok">clocked in</Badge> : <Badge>clocked out</Badge>} hint={open ? `since ${new Date(open.clock_in).toLocaleTimeString()}` : ''} />
        <Stat label="Next shift" value={next ? new Date(next.starts_at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '—'} hint={next?.position} />
        <Stat label="My open items" value={d.queue_items.length} />
        <Stat label="Latest QA" value={d.qa[0]?.score ?? '—'} />
      </div>
      <Panel title="Time clock" actions={open ? <button className="btn btn-gold" onClick={() => run(() => api('/portal/employee/clock-out', { body: {} }))}>Clock out</button> : <button className="btn btn-gold" onClick={() => run(() => api('/portal/employee/clock-in', { body: {} }))}>Clock in</button>}>
        <table className="table compact"><thead><tr><th>Shift</th><th>Position</th><th>Attendance</th></tr></thead>
          <tbody>{d.shifts.map((s: any) => <tr key={s.id}><td>{new Date(s.starts_at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} – {new Date(s.ends_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td><td>{s.position}</td><td><Badge tone={s.attendance === 'on_time' ? 'ok' : s.attendance === 'late' ? 'warn' : s.attendance === 'absent' ? 'bad' : 'cyan'}>{s.attendance.replace(/_/g, ' ')}</Badge></td></tr>)}</tbody></table>
      </Panel>
      <Panel title="My work queue" actions={<button className="btn btn-gold" onClick={() => run(async () => { const r = await api('/portal/employee/queue/next', { body: {} }); if (r.empty) setErr(new Error('No waiting items right now.')); })}>Get next item</button>}>
        {d.queue_items.length === 0 ? <Empty>No assigned items. Clock in and press “Get next item”.</Empty> : d.queue_items.map((i: any) => <div key={i.id} className="queue-item">
          <div className="row wrap"><Badge>P{i.priority}</Badge><b>{i.subject}</b><Badge tone={itemTone(i.status)}>{i.status}</Badge>{i.sla_breached && <Badge tone="bad">SLA breached</Badge>}<small className="muted">{i.client_name} · {i.queue_name} · due {when(i.due_at)}</small></div>
          <div className="row wrap">{i.status === 'assigned' && <button className="btn sm" onClick={() => run(() => api(`/portal/employee/queue/${i.id}/status`, { body: { status: 'in_progress' } }))}>Start</button>}
            <button className="btn sm btn-ghost" onClick={() => run(() => api(`/portal/employee/queue/${i.id}/status`, { body: { status: 'escalated' } }))}>Escalate</button>
            <input placeholder="Disposition" value={disp[i.id] ?? ''} onChange={(e) => setDisp({ ...disp, [i.id]: e.target.value })} />
            <button className="btn sm btn-gold" disabled={!disp[i.id]} onClick={() => run(() => api(`/portal/employee/queue/${i.id}/status`, { body: { status: 'resolved', disposition: disp[i.id] } }))}>Resolve</button></div>
        </div>)}
      </Panel>
      <div className="grid-2">
        <Panel title="My quality scorecards">{d.qa.length === 0 ? <Empty>No evaluations yet.</Empty> : d.qa.map((q: any) => <div key={q.id} className="qa-card">
          <div className="row"><Badge tone={q.score >= 85 ? 'ok' : 'warn'}>{q.score}</Badge><small className="muted">{when(q.created_at)}</small>{q.acknowledged_at ? <Badge tone="ok">acknowledged</Badge> : <button className="btn sm" onClick={() => run(() => api(`/portal/employee/qa/${q.id}/acknowledge`, { body: {} }))}>Acknowledge</button>}</div>
          <small>{q.criteria.map((c: any) => `${c.name}: ${c.score}`).join(' · ')}</small>{q.coaching_notes && <p className="small">Coaching: {q.coaching_notes}</p>}</div>)}</Panel>
        <Panel title="My tasks">{d.tasks.length === 0 ? <Empty>No open tasks.</Empty> : <ul>{d.tasks.map((t: any) => <li key={t.id}>{t.title} <small className="muted">{when(t.due_at)}</small></li>)}</ul>}</Panel>
      </div>
      <MyLearning embedded />
    </div>
  );
}

// ═════════ Customer portal (borrowers / clients) ═════════
export function CustomerPortal() {
  const { logout } = useApp();
  const me = useLoad(() => api('/portal/customer/me'));
  const ag = useLoad(() => api('/portal/customer/agreements'));
  const docs = useLoad(() => api('/portal/customer/documents'));
  const msgs = useLoad(() => api('/portal/customer/messages'));
  const [body, setBody] = useState(''); const [err, setErr] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const upload = async (f: File) => { setBusy(true); setErr(null); try { const b64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = rej; r.readAsDataURL(f); });
    await api('/portal/customer/documents', { body: { name: f.name, mime: f.type, content_base64: b64 } }); docs.reload(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  const sign = async (id: string) => { setErr(null); try { const r = await api(`/portal/customer/agreements/${id}/sign`, { body: {} }); window.location.href = r.signing_link; } catch (e) { setErr(e); } };
  const c = me.data?.client;
  return (
    <div className="client-portal">
      <header className="cp-header"><div><b>{c?.business_name ?? me.data?.company ?? 'Client portal'}</b><small>Secure client portal</small></div><div className="row"><span>{c ? `${c.first_name} ${c.last_name}` : ''}</span><button className="btn btn-ghost" onClick={logout}>Sign out</button></div></header>
      <main className="cp-main">
        <ErrorNote error={err ?? me.error} />
        {c && <section className="cp-card"><h2>Hello, {c.first_name}</h2><p>Your file status: <b>{c.status}</b> · stage <b>{c.stage}</b></p>{c.disclosures && <p className="cp-disclosure">{c.disclosures}</p>}</section>}
        <CustomerProgram onError={setErr} />
        <CustomerApplications onError={setErr} />
        <CustomerProfile phone={c?.phone ?? ''} onSaved={me.reload} />
        <section className="cp-card"><h3>Agreements</h3>{ag.data?.length === 0 ? <p className="muted">No agreements yet.</p> :
          <table className="table compact"><tbody>{ag.data?.map((a: any) => <tr key={a.id}><td>{a.title}</td><td>{a.status === 'completed' ? 'Completed' : a.client_signed_at ? 'Signed — awaiting countersignature' : 'Awaiting your signature'}</td>
            <td>{a.status === 'completed' ? <button className="btn sm" onClick={() => download(`/portal/customer/agreements/${a.id}/signed.pdf`, `${a.title}.pdf`).catch(setErr)}>Download signed copy</button> : !a.client_signed_at && <button className="btn sm btn-gold" onClick={() => sign(a.id)}>Review & sign</button>}</td></tr>)}</tbody></table>}</section>
        <section className="cp-card"><h3>Documents</h3><p className="muted small">Upload PDF, PNG or JPEG (max 10 MB). Files are encrypted when stored.</p>
          <input type="file" aria-label="Upload document" accept="application/pdf,image/png,image/jpeg" disabled={busy} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
          <ul>{docs.data?.map((d: any) => <li key={d.id}>{d.name} <small className="muted">{when(d.created_at)}</small></li>)}</ul></section>
        <section className="cp-card"><h3>Secure messages</h3>
          <div className="cp-thread" role="log" tabIndex={0} aria-label="Messages">{msgs.data?.map((m: any) => <div key={m.id} className={`cp-msg ${m.direction}`}>{m.body}<time>{when(m.created_at)}</time></div>)}</div>
          <div className="row"><input placeholder="Write a message…" value={body} onChange={(e) => setBody(e.target.value)} /><button className="btn btn-gold" disabled={!body} onClick={async () => { try { await api('/portal/customer/messages', { body: { body } }); setBody(''); msgs.reload(); } catch (e) { setErr(e); } }}>Send</button></div></section>
        <p className="muted small">Never send your card number or card security code (CVV) in a message.</p>
      </main>
    </div>
  );
}

// ═════════ BPO client portal ═════════
export function BpoClientPortal() {
  const { logout } = useApp();
  const rep = useLoad(() => api('/bpo-client/report'));
  const items = useLoad(() => api('/bpo-client/items'));
  return (
    <div className="client-portal">
      <header className="cp-header"><div><b>Client operations</b><small>Service levels & work items</small></div><button className="btn btn-ghost" onClick={logout}>Sign out</button></header>
      <main className="cp-main dark">
        <ErrorNote error={rep.error} />
        {rep.data?.map((r: any) => <Panel key={r.client.id} title={r.client.name}><ClientReport r={r} /></Panel>)}
        <Panel title="Work items"><table className="table compact"><thead><tr><th>Subject</th><th>Queue</th><th>Status</th><th>Created</th><th>Due</th><th>Disposition</th></tr></thead>
          <tbody>{items.data?.map((i: any) => <tr key={i.id}><td>{i.subject}</td><td>{i.queue_name}</td><td><Badge tone={itemTone(i.status)}>{i.status}</Badge>{i.sla_breached && <Badge tone="bad">SLA</Badge>}</td><td>{when(i.created_at)}</td><td>{when(i.due_at)}</td><td>{i.disposition}</td></tr>)}</tbody></table></Panel>
      </main>
    </div>
  );
}

// ═════════ Student-only portal ═════════
export function StudentPortal() {
  const { logout } = useApp();
  return <div className="client-portal"><header className="cp-header"><div><b>MCA Financing Academy</b><small>Student portal</small></div><button className="btn btn-ghost" onClick={logout}>Sign out</button></header><main className="cp-main dark"><MyLearning embedded /></main></div>;
}

// ═════════ Public pages ═════════
export function ActivatePortal() {
  const { token = '' } = useParams();
  const [pw, setPw] = useState(''); const [pw2, setPw2] = useState(''); const [done, setDone] = useState<string | null>(null); const [err, setErr] = useState<unknown>(null);
  const go = async () => { setErr(null); try { const r = await api(`/portal-activate/${token}`, { body: { password: pw } }); setDone(r.email); } catch (e) { setErr(e); } };
  return <div className="sign-page"><div className="sign-card narrow"><div className="sign-brand"><b>Secure client portal</b><small>Account activation</small></div>
    {done ? <><h2>Your portal is ready.</h2><p>Sign in with <b>{done}</b> and your new password.</p><a className="btn btn-gold" href="/">Go to sign in</a></> : <>
      <p>Choose a password of at least 12 characters.</p>
      <label className="field"><span>Password</span><input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
      <label className="field"><span>Confirm password</span><input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
      <button className="btn btn-gold" disabled={pw.length < 12 || pw !== pw2} onClick={go}>Activate</button><ErrorNote error={err} /></>}
  </div></div>;
}
export function VerifyCertificate() {
  const { serial = '' } = useParams();
  const v = useLoad(() => api(`/certificates/${serial}`), [serial]);
  return <div className="sign-page"><div className="sign-card narrow"><div className="sign-brand"><b>Certificate verification</b><small>MCA Financing Academy · Aetherion</small></div>
    {v.error ? <><h2>Not found</h2><p>No certificate exists with serial {serial}.</p></> : !v.data ? <p>Checking…</p> : <>
      <h2>{v.data.valid ? '✔ Valid certificate' : '✖ Certificate record failed integrity check'}</h2>
      <table className="table compact"><tbody><tr><td>Recipient</td><td>{v.data.recipient_name}</td></tr><tr><td>Certificate</td><td>{v.data.course_title}</td></tr><tr><td>Score</td><td>{v.data.score}%</td></tr><tr><td>Issued</td><td>{when(v.data.issued_at)}</td></tr><tr><td>Serial</td><td>{v.data.serial}</td></tr><tr><td>Fingerprint</td><td><code>{v.data.sha256.slice(0, 24)}…</code></td></tr></tbody></table></>}
  </div></div>;
}

// ═════════ Staff: portal admin (invite + messages) on CRM lead drawer is in CRM; this page lists portal messages ═════════
export function PortalInbox() {
  const msgs = useLoad(() => api('/portal/messages'));
  const [reply, setReply] = useState<Record<string, string>>({}); const [err, setErr] = useState<unknown>(null);
  const byLead: Record<string, any[]> = {};
  for (const x of (msgs.data ?? []) as any[]) (byLead[x.lead_id] ??= []).push(x);
  return <div><PageHeader glyph="portal" title="Client portal inbox" subtitle="Secure two-way messages with clients" /><ErrorNote error={err} />
    {Object.keys(byLead).length === 0 ? <Empty>No portal messages yet. Invite a client from a CRM lead.</Empty> : Object.entries(byLead).map(([lead, list]) => <Panel key={lead} title={`${list[0].first_name} ${list[0].last_name}`}>
      <div className="cp-thread dark" role="log" tabIndex={0} aria-label="Messages">{[...list].reverse().map((m) => <div key={m.id} className={`cp-msg ${m.direction}`}>{m.body}<time>{when(m.created_at)}</time></div>)}</div>
      <div className="row"><input placeholder="Reply…" value={reply[lead] ?? ''} onChange={(e) => setReply({ ...reply, [lead]: e.target.value })} /><button className="btn btn-gold" disabled={!reply[lead]} onClick={async () => { try { await api('/portal/messages', { body: { lead_id: lead, body: reply[lead] } }); setReply({ ...reply, [lead]: '' }); msgs.reload(); } catch (e) { setErr(e); } }}>Send</button></div>
    </Panel>)}</div>;
}

const CP_STATUS: Record<string, string> = { draft: 'Being prepared', submitted: 'Submitted', in_review: 'In review', pending_documents: 'Documents needed', approved: 'Approved', declined: 'Declined', withdrawn: 'Withdrawn', closed: 'Closed' };
/** The client's own program: savings progress, debts, deposit schedule, and settlement offers they can approve. */
function CustomerProgram({ onError }: { onError: (e: unknown) => void }) {
  const p = useLoad(() => api('/portal/customer/program'));
  const [ok, setOk] = useState('');
  if (!p.data || (!p.data.enrollment && p.data.debts.length === 0)) return null;
  const { enrollment: e, deposits, debts, offers } = p.data;
  const total = deposits.reduce((s: number, d: any) => s + d.amount_minor, 0);
  const next = deposits.find((d: any) => d.status === 'scheduled');
  const pending = offers.filter((o: any) => o.status === 'proposed');
  const fee = (o: any) => { const debt = debts.find((d: any) => d.id === o.debt_id); return e ? Math.round(((debt?.enrolled_balance_minor ?? o.current_balance_minor) * e.fee_bp) / 10000) : 0; };
  const approve = async (o: any) => {
    const f = fee(o);
    const text = `Approve settlement with ${o.creditor_name}?\n\nYou pay ${money(o.amount_minor)} in ${o.installments} payment(s) starting ${String(o.first_payment_date).slice(0, 10)}, instead of ${money(o.current_balance_minor)}.\nOur fee for this settlement: ${money(f)}.\n\nYour approval is recorded as your authorization.`;
    if (!window.confirm(text)) return;
    setOk(''); try { await api(`/portal/customer/offers/${o.id}/approve`, { body: { confirm: true } }); setOk(`Settlement with ${o.creditor_name} approved.`); p.reload(); } catch (x) { onError(x); }
  };
  return <section className="cp-card" aria-label="My program">
    <h3>My program {p.data.client_no && <small className="muted">· {p.data.client_no}</small>}</h3>
    {ok && <p className="ok-text" role="status">{ok}</p>}
    {e && <>
      <p>{e.program.replace(/_/g, ' ')} · <b>{e.status}</b> · {e.term_months} monthly deposits of {money(e.monthly_deposit_minor)}</p>
      <div className="cp-progress" role="progressbar" aria-label="Savings progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={p.data.saved_minor}>
        <span style={{ width: `${total ? Math.min(100, (p.data.saved_minor / total) * 100) : 0}%` }} /></div>
      <p className="small">Saved <b>{money(p.data.saved_minor)}</b> of {money(total)}{next && <> · next deposit {money(next.amount_minor)} on {String(next.due_date).slice(0, 10)}</>}</p>
    </>}
    {pending.length > 0 && <div className="cp-offers"><h4>Settlement offers awaiting your approval</h4>
      {pending.map((o: any) => <div key={o.id} className="cp-offer">
        <div><b>{o.creditor_name}</b><br /><small>{money(o.amount_minor)} instead of {money(o.current_balance_minor)} ({Math.round((1 - o.amount_minor / Math.max(1, o.current_balance_minor)) * 100)}% less) · {o.installments} payment(s) from {String(o.first_payment_date).slice(0, 10)}{o.expires_on && ` · offer expires ${String(o.expires_on).slice(0, 10)}`} · fee {money(fee(o))}</small></div>
        <button className="btn btn-gold sm" onClick={() => approve(o)}>Approve</button></div>)}</div>}
    <h4>My debts</h4>
    <table className="table compact"><tbody>{debts.map((d: any) => <tr key={d.id}><td>{d.creditor_name}{d.account_last4 && <small className="muted"> …{d.account_last4}</small>}</td><td className="num">{money(d.current_balance_minor)}</td><td><Badge tone={d.status === 'settled' ? 'ok' : d.status === 'in_negotiation' ? 'cyan' : 'muted'}>{d.status.replace(/_/g, ' ')}</Badge></td></tr>)}</tbody></table>
    {deposits.length > 0 && <details><summary>Deposit schedule ({deposits.length})</summary>
      <table className="table compact"><tbody>{deposits.map((d: any) => <tr key={d.seq}><td>#{d.seq}</td><td>{String(d.due_date).slice(0, 10)}</td><td className="num">{money(d.amount_minor)}</td><td>{d.status}</td></tr>)}</tbody></table></details>}
  </section>;
}

function CustomerApplications({ onError }: { onError: (e: unknown) => void }) {
  const list = useLoad(() => api('/portal/customer/cases'));
  const [busy, setBusy] = useState<string | null>(null); const [done, setDone] = useState('');
  const upload = async (caseId: string, f: File) => { setBusy(caseId); setDone(''); try { const b64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = rej; r.readAsDataURL(f); });
    await api(`/portal/customer/cases/${caseId}/documents`, { body: { name: f.name, mime: f.type, content_base64: b64 } }); setDone(`${f.name} received`); list.reload(); } catch (e) { onError(e); } finally { setBusy(null); } };
  return <section className="cp-card"><h3>My applications</h3>
    {done && <p role="status" className="cp-ok">{done}</p>}
    {(list.data ?? []).length === 0 ? <p className="muted">No applications yet.</p> : list.data.map((c: any) => <div key={c.id} className="cp-app">
      <div className="row between"><div><b>{c.type_name}</b> <small className="muted">{c.case_number}</small></div><span className={`cp-status s-${c.status}`}>{CP_STATUS[c.status] ?? c.status}</span></div>
      <ol className="cp-steps">{c.timeline.map((t: any, i: number) => <li key={i}>{t.kind === 'created' ? 'Application started' : t.kind === 'customer_upload' ? 'You uploaded a document' : t.kind === 'document' ? 'Document added by our team' : CP_STATUS[t.to_status] ?? t.to_status} <time>{when(t.created_at)}</time></li>)}</ol>
      {!['withdrawn', 'closed'].includes(c.status) && <label className="cp-upload">{c.status === 'pending_documents' ? 'Upload the requested documents' : 'Add a supporting document'} (PDF, PNG, JPEG)
        <input type="file" aria-label="Upload document" accept="application/pdf,image/png,image/jpeg" disabled={busy === c.id} onChange={(e) => e.target.files?.[0] && upload(c.id, e.target.files[0])} /></label>}
    </div>)}
  </section>;
}
function CustomerProfile({ phone, onSaved }: { phone: string; onSaved: () => void }) {
  const [v, setV] = useState(phone); const [msg, setMsg] = useState(''); const [err, setErr] = useState<unknown>(null);
  return <section className="cp-card"><h3>My profile</h3>
    <div className="row"><label className="field"><span>Mobile phone</span><input value={v} onChange={(e) => setV(e.target.value)} placeholder="+1 555 010 2020" /></label>
      <button className="btn btn-gold" disabled={!v || v === phone} onClick={async () => { setErr(null); setMsg(''); try { await api('/portal/customer/profile', { method: 'PATCH', body: { phone: v } }); setMsg('Profile saved'); onSaved(); } catch (e) { setErr(e); } }}>Save</button></div>
    {msg && <p role="status" className="cp-ok">{msg}</p>}<ErrorNote error={err} />
    <p className="muted small">To change your e-mail address, send us a secure message.</p></section>;
}
