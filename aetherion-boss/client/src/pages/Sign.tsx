import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../api';
import { ErrorNote } from '../components/ui';
import SignatureManager, { type Adopted } from '../components/SignatureManager';

const PdfPages = lazy(() => import('../components/PdfPages'));
type Pl = { page: number; x: number; y: number };
type Point = { id: string; title: string; required: boolean; note?: string | null; page: number; at: Pl; date_at: Pl | null };

/**
 * Public signing page — reached only through a one-time link. No login, no navigation into the platform.
 * Flow (like Forth's ClixSign): Welcome (disclosures + consent) → Begin Signing → adopt a signature (type or draw) →
 * the document with every place to sign highlighted ("Sign Here"); Next field jumps to each one and a click places the
 * adopted signature; dates fill in automatically with today's date → Finish Document. The agent's signature is applied
 * automatically when the client finishes (when the agent has authorized it), dated the same day.
 */
export default function Sign() {
  const { token = '' } = useParams();
  const [d, setD] = useState<any>(null); const [err, setErr] = useState<unknown>(null);
  const [agree, setAgree] = useState(false); const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false); const [done, setDone] = useState<any>(null); const [declined, setDeclined] = useState(false);
  const [adopted, setAdopted] = useState<Adopted | null>(null); const [managing, setManaging] = useState(false);
  const [placed, setPlaced] = useState<Record<string, boolean>>({});
  const [zoom, setZoom] = useState(1);
  const scroller = useRef<HTMLDivElement>(null);
  const load = () => api(`/sign/${token}`).then(setD).catch(setErr);
  useEffect(() => { load(); }, [token]);

  const points: Point[] = d?.points ?? [];
  const required = points.filter((p) => p.required);
  const allRequired = required.every((p) => placed[p.id]);
  const nextOpen = points.find((p) => !placed[p.id] && p.required) ?? points.find((p) => !placed[p.id]);
  const goTo = useCallback((id: string) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-field="${id}"]`);
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus({ preventScroll: true }); }
  }, []);
  const place = (p: Point) => {
    if (!adopted) { setManaging(true); return; }
    setPlaced((x) => ({ ...x, [p.id]: !x[p.id] }));
    if (!placed[p.id]) { const nxt = points.find((q) => q.id !== p.id && !placed[q.id] && q.required); if (nxt) setTimeout(() => goTo(nxt.id), 250); }
  };

  const consent = async () => {
    setErr(null);
    try { await api(`/sign/${token}/consent`, { body: { agree_electronic_records: true, acknowledge_disclosures: true } }); await load(); setManaging(true); } catch (e) { setErr(e); }
  };
  const finish = async () => {
    if (!adopted) return;
    setErr(null); setBusy(true);
    try {
      const ids = points.filter((p) => placed[p.id]).map((p) => p.id);
      setDone(await api(`/sign/${token}/sign`, { body: { intent: true, signature_name: adopted.name, signature_image: adopted.image, points: ids } }));
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const decline = async () => {
    if (!confirm('Decline to sign this agreement? The link will stop working and Student Loans Solutions will be notified.')) return;
    const reason = prompt('Optional: tell us why you are declining') ?? '';
    setErr(null); setBusy(true);
    try { await api(`/sign/${token}/decline`, { body: reason.trim() ? { reason: reason.trim() } : {} }); setDeclined(true); } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  if (declined) return <div className="sign-page"><div className="sign-card"><h1>You declined this agreement</h1><p>Nothing was signed. This link no longer works. Contact Student Loans Solutions if you change your mind; they can prepare a new agreement.</p></div></div>;
  if (err && !d) return <div className="sign-page"><div className="sign-card"><h1>Signing link unavailable</h1><ErrorNote error={err} /><p>Please contact Student Loans Solutions for a new link.</p></div></div>;
  if (!d) return <div className="sign-page"><div className="sign-card"><p>Loading your agreement…</p></div></div>;
  const brand = <div className="sign-brand"><b>{d.business ?? 'Student Loans Solutions'}</b><small>Secure electronic signing · Aetherion Agreement Center</small></div>;

  if (done || d.signer.signed_at) return <div className="sign-page"><div className="sign-card">{brand}<h1>{d.packet.title}</h1>
    <div className="sign-done" role="status"><h2>Signature Package Completed</h2>
      <p>Thank you, {d.signer.name}. Your signature is recorded and dated {d.signing_date}.</p>
      <p>{done?.status === 'completed' || d.packet.status === 'completed' ? 'The agreement is complete and signed by both parties. Student Loans Solutions will provide your signed copy.' : 'Your agent will countersign, and Student Loans Solutions will provide your signed copy.'}</p>
      <p className="muted small">Keep the Notice of Cancellation page: you may cancel within 3 business days (5 in Alaska).</p></div></div></div>;

  // ── Welcome: disclosures and consent ──
  if (!d.signer.consented) return <div className="sign-page"><div className="sign-card">{brand}<h1>{d.packet.title}</h1>
    <p>Hello {d.signer.name}. Please review the disclosures below, then begin signing. You will see the full agreement before you sign.</p>
    <section className="disclosures"><h3>Important disclosures</h3><ul>{d.disclosures.map((x: string) => <li key={x}>{x}</li>)}</ul></section>
    <section><h3>Consent to electronic records</h3>
      <label className="check block"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> {d.consent_text}</label>
      <label className="check block"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I have read the disclosures above, including the arbitration clause, class action waiver and limitation of liability.</label>
      <button className="btn btn-gold big" disabled={!agree || !ack} onClick={consent}>Begin Signing</button></section>
    <ErrorNote error={err} />
    <p className="small muted sign-decline">Not ready to sign? <button type="button" className="btn-link" disabled={busy} onClick={decline}>Decline to sign</button></p>
  </div></div>;

  // ── Signing: the document with highlighted fields ──
  const company = d.company as null | { name: string; auto: boolean; signed: boolean; points: { id: string; title: string; page: number; at: Pl; date_at: Pl | null }[] };
  const overlay = (page: number, s: number, size: { w: number; h: number }) => {
    const box = (p: Pl, w: number, h: number, lift = 3) => ({ left: p.x * s, top: (size.h - (p.y - lift) - h) * s, width: w * s, height: h * s });
    return <>
      {points.filter((p) => p.page === page).map((p) => <span key={p.id}>
        <button type="button" data-field={p.id} className={`sign-field ${placed[p.id] ? 'signed' : p.required ? 'required' : 'optional'}`} style={box(p.at, 150, 26)}
          onClick={() => place(p)} aria-label={placed[p.id] ? `Signed: ${p.title}. Select to remove.` : `Sign here: ${p.title}${p.required ? ' (required)' : ' (optional)'}`} title={p.title}>
          {placed[p.id] && adopted ? <img src={adopted.image} alt="" /> : <span>{p.required ? 'Sign Here' : 'Sign (optional)'} ▾</span>}
        </button>
        {p.date_at && <span className={`sign-date ${placed[p.id] ? 'filled' : ''}`} style={box(p.date_at, 80, 13, -2)} aria-hidden={!placed[p.id]}>{placed[p.id] ? d.signing_date : 'Date'}</span>}
      </span>)}
      {company?.points.filter((p) => p.page === page).map((p) => <span key={p.id}>
        <span className="sign-field agent" style={box(p.at, 150, 26)} title={p.title}>{company.auto ? `Agent: ${company.name} — signs automatically` : `Agent: ${company.name} — countersigns`}</span>
        {p.date_at && <span className="sign-date agent" style={box(p.date_at, 80, 13, -2)}>{company.auto ? d.signing_date : 'Date'}</span>}
      </span>)}
    </>;
  };
  const doneCount = points.filter((p) => placed[p.id]).length;

  return <div className="sign-page wide">
    {managing && <SignatureManager defaultName={adopted?.name ?? d.signer.name} lockName onAdopt={(a) => { setAdopted(a); setManaging(false); const first = points.find((p) => p.required && !placed[p.id]); if (first) setTimeout(() => goTo(first.id), 300); }}
      onCancel={adopted ? () => setManaging(false) : undefined} />}
    <div className="sign-card wide">{brand}<h1>{d.packet.title}</h1>
      <div className="sign-toolbar row wrap" role="toolbar" aria-label="Document tools">
        <button className="btn sm" onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.25).toFixed(2)))} aria-label="Zoom out">−</button>
        <span className="small">{Math.round(zoom * 100)}%</span>
        <button className="btn sm" onClick={() => setZoom((z) => Math.min(2, +(z + 0.25).toFixed(2)))} aria-label="Zoom in">+</button>
        <span className="spacer" />
        <button className="btn sm" onClick={() => setManaging(true)}>{adopted ? 'Change my signature' : 'Create my signature'}</button>
        <button className="btn sm btn-gold" disabled={!nextOpen} onClick={() => nextOpen && goTo(nextOpen.id)}>{nextOpen ? 'Next field ▸' : 'All fields signed ✓'}</button>
      </div>
      <div className="sign-layout">
        <div className="sign-pdf" ref={scroller}>
          <Suspense fallback={<p className="muted">Loading the agreement…</p>}><PdfPages url={`/api/sign/${token}/document.pdf`} label="Agreement document" zoom={zoom} overlay={overlay} /></Suspense>
        </div>
        <aside className="sign-side" aria-label="Field summary">
          <h3>Field Summary</h3>
          <p className="small">{doneCount} of {points.length} signed · {required.length} required</p>
          <ol className="sign-fields">{points.map((p) => <li key={p.id} className={placed[p.id] ? 'ok' : ''}>
            <button className="btn-link" onClick={() => goTo(p.id)}>{placed[p.id] ? '✓' : p.required ? '●' : '○'} {p.title}</button> <small className="muted">p.{p.page}{p.required ? '' : ' · optional'}</small></li>)}</ol>
          <p className="small">Dates are filled in automatically with today's date, {d.signing_date}.</p>
          {company && <p className="small"><b>Signing Actions</b><br />1. {d.signer.name} (you)<br />2. {company.name} — {company.auto ? 'agent signature applied automatically when you finish' : 'agent countersigns after you'}</p>}
          <p className="small muted">Sensitive numbers are masked in this preview. Document fingerprint {d.template.source_sha256.slice(0, 12)}… · packet {d.packet.snapshot_sha256.slice(0, 12)}…</p>
          <p><a className="btn sm" href={`/api/sign/${token}/document.pdf`} target="_blank" rel="noopener noreferrer">Open / download the PDF</a></p>
          <details><summary className="small">Your information on file</summary><table className="table compact"><tbody>{d.values.map((v: any) => <tr key={v.label}><td>{v.label}</td><td>{v.value}</td></tr>)}</tbody></table></details>
          <button type="button" className="btn-link small" disabled={busy} onClick={decline}>Decline to Sign</button>
        </aside>
      </div>
      <div className="sign-finish">
        <ErrorNote error={err} />
        {!adopted ? <button className="btn btn-gold big" onClick={() => setManaging(true)}>Create my signature to start</button>
          : <button className="btn btn-gold big" disabled={busy || !allRequired} onClick={finish}>{busy ? 'Finishing…' : 'Finish Document'}</button>}
        {adopted && !allRequired && <p className="muted small">Click every highlighted “Sign Here” field ({required.length - required.filter((p) => placed[p.id]).length} left). Use “Next field” to jump to the next one.</p>}
        {adopted && allRequired && <p className="small">By selecting Finish Document, I agree to sign this agreement electronically with the signature shown, dated {d.signing_date}.</p>}
      </div>
    </div>
  </div>;
}
