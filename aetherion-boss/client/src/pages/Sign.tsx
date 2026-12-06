import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../api';
import { ErrorNote } from '../components/ui';
import SignatureManager, { type Adopted } from '../components/SignatureManager';
import logo from '../assets/sls-logo.png';

const PdfPages = lazy(() => import('../components/PdfPages'));
type Pl = { page: number; x: number; y: number };
type Point = { id: string; kind: 'signature' | 'initials'; title: string; required: boolean; note?: string | null; page: number; at: Pl; date_at: Pl | null };
/** Welcome / completion layout: brand panel (logo, company name and slogan) on the left, content on the right. */
function Shell({ children }: { children: ReactNode }) {
  return <div className="sign-page"><div className="sign-split"><div className="sign-split-art"><img className="sign-logo" src={logo} alt="Student Loans Solutions — Your path to financial freedom" /></div><div className="sign-split-main">{children}</div></div></div>;
}
const initialsBadge = (n: string) => n.trim().split(/\s+/).map((w) => w.replace(/[^\p{L}]/gu, '')[0] ?? '').join('').slice(0, 2).toUpperCase();

/**
 * Public signing page — reached only through a one-time link. No login, no navigation into the platform.
 * Modelled on Forth's ClixSign (owner request 2026-12-06), in Student Loans Solutions' branding:
 * Welcome (who is asking, expiry, disclosures, consent) → Begin Signing → Signature Manager (type or draw the signature and
 * initials) → the document with every "Sign Here" / "Initial Here" field highlighted; "Next Field" jumps to the next one and
 * a click places the adopted signature; dates fill in with today's date; Field Summary, Signing Actions and Participants on
 * the right → Finish Document → Signature Package Completed (a copy is emailed). The agent's signature is applied
 * automatically when the client finishes (when the agent authorized it), dated the same day.
 */
export default function Sign() {
  const { token = '' } = useParams();
  const [d, setD] = useState<any>(null); const [err, setErr] = useState<unknown>(null);
  const [agree, setAgree] = useState(false); const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false); const [done, setDone] = useState<any>(null); const [declined, setDeclined] = useState(false);
  const [adopted, setAdopted] = useState<Adopted | null>(null); const [managing, setManaging] = useState(false);
  const [placed, setPlaced] = useState<Record<string, boolean>>({});
  const [zoom, setZoom] = useState(1); const [locator, setLocator] = useState(true); const [helper, setHelper] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const load = () => api(`/sign/${token}`).then(setD).catch(setErr);
  useEffect(() => { load(); }, [token]);
  // live progress for the agent (signature adopted, fields placed) so they can guide the client; nothing is signed by this
  const signing = !!d && d.signer.consented && !d.signer.signed_at && !done;
  const placedIds = Object.keys(placed).filter((k) => placed[k]).sort().join(',');
  useEffect(() => {
    if (!signing) return;
    const t = setTimeout(() => { api(`/sign/${token}/progress`, { body: { adopted: !!adopted, placed: placedIds ? placedIds.split(',') : [] } }).catch(() => undefined); }, 700);
    return () => clearTimeout(t);
  }, [signing, !!adopted, placedIds, token]);

  const points: Point[] = d?.points ?? [];
  const required = points.filter((p) => p.required); const optional = points.filter((p) => !p.required);
  const reqLeft = required.filter((p) => !placed[p.id]).length;
  const nextOpen = points.find((p) => !placed[p.id] && p.required) ?? points.find((p) => !placed[p.id]);
  const goTo = useCallback((id: string) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-field="${id}"]`);
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus({ preventScroll: true }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1200); }
  }, []);
  const place = (p: Point) => {
    if (!adopted) { setManaging(true); return; }
    const on = !placed[p.id];
    setPlaced((x) => ({ ...x, [p.id]: on }));
    if (on) { const nxt = points.find((q) => q.id !== p.id && !placed[q.id] && q.required); if (nxt) setTimeout(() => goTo(nxt.id), 300); }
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
      const r = await api(`/sign/${token}/sign`, { body: { intent: true, signature_name: adopted.name, signature_image: adopted.image, initials_image: adopted.initialsImage, points: ids } });
      await load();   // the same link now shows the signed state and the copy
      setDone(r);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const decline = async () => {
    if (!confirm('Decline to sign this agreement? The link will stop working and Student Loans Solutions will be notified.')) return;
    const reason = prompt('Optional: tell us why you are declining') ?? '';
    setErr(null); setBusy(true);
    try { await api(`/sign/${token}/decline`, { body: reason.trim() ? { reason: reason.trim() } : {} }); setDeclined(true); } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  if (declined) return <Shell><h1>You declined this agreement</h1><p>Nothing was signed. This link no longer works. Contact Student Loans Solutions if you change your mind; they can prepare a new agreement.</p></Shell>;
  if (err && !d) return <Shell><h1>Signing link unavailable</h1><ErrorNote error={err} /><p>Please contact Student Loans Solutions for a new link.</p></Shell>;
  if (!d) return <div className="sign-page"><div className="sign-card"><p>Loading your agreement…</p></div></div>;

  if (done || d.signer.signed_at) {
    const completed = done?.status === 'completed' || d.packet.status === 'completed';
    const signedOn = d.signer.signed_on ?? d.signing_date;
    return <Shell><h1>{done ? 'Signature Package Completed' : 'You have signed this agreement'}</h1>
      <p>{done ? 'Your signature package was successfully signed' : `You signed this agreement on ${signedOn}`}{completed ? ' & completed' : ''}. Your document is effective on <b>{signedOn}</b>.</p>
      {completed
        ? <SaveCopy url={`/api/sign/${token}/document.pdf`} title={d.packet.title} />
        : <p>Your agent will countersign, then your signed copy will be ready here and emailed to you.</p>}
      <p>Thank you for signing with {d.sender.company}!{completed ? ' A copy has also been emailed to you.' : ''} Please contact <b>{d.sender.name}</b> ({d.sender.contact}) if you have any questions or concerns.</p>
      <p className="muted small">Keep the Notice of Cancellation page: you may cancel within 3 business days (5 in Alaska). You can come back to this same link for {d.signer.copy_days ?? 30} days to download your copy again.</p></Shell>;
  }

  // ── Welcome ──
  if (!d.signer.consented) return <Shell>
    <h1>Welcome, {d.signer.name}</h1>
    <p>You have been requested to electronically sign a document by the party below.</p>
    <div className="sign-party"><span className="sign-avatar">{initialsBadge(d.sender.name)}</span><div><b>{d.sender.name}</b><br /><span className="muted">{d.sender.company}</span></div></div>
    <p className="sign-doc-title"><b>{d.packet.title}</b></p>
    {d.signer.expires_at && <p className="sign-expires">🗓 <i>This document expires on {d.signer.expires_at}</i></p>}
    <div className="sign-consent">
      <label className="check block"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> <i>{d.consent_text}</i></label>
      <label className="check block"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> <i>I will review the entire agreement before I sign, including its disclosures, the arbitration clause, class action waiver and limitation of liability.</i></label>
    </div>
    <button className="btn sign-begin" disabled={!agree || !ack} onClick={consent}>Begin Signing ›</button>
    <ErrorNote error={err} />
    <p className="small muted sign-decline">Not ready to sign? <button type="button" className="btn-link" disabled={busy} onClick={decline}>Decline to Sign</button></p>
  </Shell>;

  // ── Signing ──
  const company = d.company as null | { name: string; auto: boolean; signed: boolean; points: { id: string; kind?: string; title: string; page: number; at: Pl; date_at: Pl | null }[] };
  const overlay = (page: number, s: number, size: { w: number; h: number }) => {
    const box = (p: Pl, w: number, h: number, lift = 3) => ({ left: p.x * s, top: (size.h - (p.y - lift) - h) * s, width: w * s, height: h * s });
    return <>
      {points.filter((p) => p.page === page).map((p) => { const ini = p.kind === 'initials'; const on = placed[p.id];
        return <span key={p.id}>
          <button type="button" data-field={p.id} className={`sign-field ${ini ? 'ini' : ''} ${on ? 'signed' : p.required ? 'required' : 'optional'} ${locator ? '' : 'nolocator'}`} style={box(p.at, ini ? 60 : 150, 26)}
            onClick={() => place(p)} aria-label={on ? `${p.title}: signed. Select to remove.` : `${ini ? 'Initial here' : 'Sign here'}: ${p.title}${p.required ? ' (required)' : ' (optional)'}`} title={p.title}>
            {on && adopted ? <><img src={ini ? adopted.initialsImage : adopted.image} alt="" /><span className="sign-check" aria-hidden="true">✓</span></>
              : <span className="sign-tag">{ini ? 'Initial Here' : 'Sign Here'}{p.required ? '' : ' (optional)'}</span>}
          </button>
          {p.date_at && <span className={`sign-date ${on ? 'filled' : ''}`} style={box(p.date_at, 80, 13, -2)} aria-hidden={!on}>{on ? d.signing_date : 'Date'}</span>}
        </span>; })}
      {/* with an adopted signature the agent's signature and date are printed on the page itself; otherwise mark the spot */}
      {!company?.auto && company?.points.filter((p) => p.page === page).map((p) => <span key={p.id}>
        <span className="sign-field agent" style={box(p.at, 150, 26)} title={p.title}>{company.auto ? `${company.name} — signs automatically` : `${company.name} — countersigns`}</span>
        {p.date_at && <span className="sign-date agent" style={box(p.date_at, 80, 13, -2)}>{company.auto ? d.signing_date : 'Date'}</span>}
      </span>)}
    </>;
  };

  return <div className="sign-page wide">
    {managing && <SignatureManager defaultName={adopted?.name ?? d.signer.name} lockName onAdopt={(a) => { setAdopted(a); setManaging(false); setHelper(true); const first = points.find((p) => p.required && !placed[p.id]); if (first) setTimeout(() => goTo(first.id), 300); }}
      onCancel={adopted ? () => setManaging(false) : undefined} />}
    <div className="sign-card wide">
      <div className="sign-head"><img className="sign-logo sm" src={logo} alt="Student Loans Solutions" /><span className="muted small">{d.packet.title}</span></div>
      <div className="sign-toolbar" role="toolbar" aria-label="Document tools">
        <button className="sign-tool" onClick={() => setZoom((z) => Math.min(2, +(z + 0.25).toFixed(2)))} aria-label="Zoom in" title="Zoom in">＋</button>
        <button className="sign-tool" onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.25).toFixed(2)))} aria-label="Zoom out" title="Zoom out">－</button>
        <button className="sign-tool" onClick={() => setZoom(1)} aria-label="Fit to width" title="Fit to width">⤢</button>
        <a className="sign-tool" href={`/api/sign/${token}/document.pdf`} target="_blank" rel="noopener noreferrer" aria-label="Download the PDF" title="Download the PDF">⭳</a>
        <span className="small muted">{Math.round(zoom * 100)}%</span>
      </div>
      <div className="sign-layout">
        <div className="sign-pdf" ref={scroller}>
          {adopted && helper && nextOpen && <div className="sign-helper" role="status">
            <button className="sign-helper-x" aria-label="Hide" onClick={() => setHelper(false)}>×</button>
            {reqLeft > 0 ? <span className="sign-helper-count">{reqLeft} required field{reqLeft === 1 ? '' : 's'} remaining.</span> : <span className="sign-helper-done">Optional fields remaining.</span>}
            <i>Click / Tap Field To Place {nextOpen.kind === 'initials' ? 'INITIALS' : 'SIGNATURE'}.</i>
            <button className="btn sign-next" onClick={() => goTo(nextOpen.id)}>Next Field</button>
          </div>}
          <Suspense fallback={<p className="muted">Loading the agreement…</p>}><PdfPages url={`/api/sign/${token}/document.pdf`} label="Agreement document" zoom={zoom} overlay={overlay} /></Suspense>
        </div>
        <aside className="sign-side" aria-label="Field summary and signing actions">
          <h3>📍 Field Summary</h3>
          {reqLeft > 0 ? <button className="sign-chip req" onClick={() => nextOpen && goTo(nextOpen.id)}>{reqLeft} Required</button> : <span className="sign-chip ok">✓ Required Fields Completed</span>}
          <span className="sign-chip opt">{optional.filter((p) => !placed[p.id]).length} Optional</span>
          <small className="muted">Dates fill in automatically: {d.signing_date}</small>
          <h3>★ Signing Actions</h3>
          <ul className="sign-actions">
            {reqLeft === 0 && adopted && <li><button className="btn-link ok-text" disabled={busy} onClick={finish}>✓ Finish Document</button></li>}
            <li><button className="btn-link bad-text" disabled={busy} onClick={decline}>✖ Decline to Sign</button></li>
            <li><button className="btn-link" onClick={() => setManaging(true)}>✎ {adopted ? 'Modify Signature Method' : 'Create My Signature'}</button></li>
            <li><button className="btn-link" onClick={() => setLocator((x) => !x)}>⌖ {locator ? 'Hide' : 'Show'} Field Locator</button></li>
          </ul>
          {locator && <ol className="sign-fields">{points.map((p) => <li key={p.id} className={placed[p.id] ? 'ok' : ''}>
            <button className="btn-link" onClick={() => goTo(p.id)}>{placed[p.id] ? '✓' : p.required ? '●' : '○'} {p.kind === 'initials' ? 'Initials' : 'Signature'} — page {p.page}</button></li>)}</ol>}
          <h3>👤 Participants</h3>
          <ul className="sign-actions">
            <li>👁 {d.signer.name} <small className="muted">(you)</small></li>
            {company && <li>✍ {company.name} <small className="muted">— {company.auto ? 'already signed' : 'countersigns after you'}</small></li>}
          </ul>
          <details><summary className="small">Your information on file</summary><table className="table compact"><tbody>{d.values.map((v: any) => <tr key={v.label}><td>{v.label}</td><td>{v.value}</td></tr>)}</tbody></table>
            <small className="muted">Sensitive numbers are masked in this preview.</small></details>
        </aside>
      </div>
      <div className={`sign-finish ${reqLeft === 0 && adopted ? 'ready' : ''}`}>
        <ErrorNote error={err} />
        {!adopted ? <><span>Create your signature to start signing.</span><button className="btn sign-adopt-start" onClick={() => setManaging(true)}>Create My Signature</button></>
          : reqLeft === 0 ? <><span className="ok-text">✓ All required fields successfully completed.</span><button className="btn sign-finish-btn" disabled={busy} onClick={finish}>{busy ? 'Finishing…' : 'Finish Document'}</button></>
          : <><span>{reqLeft} required field{reqLeft === 1 ? '' : 's'} remaining — click each highlighted “Sign Here”.</span><button className="btn sign-next" onClick={() => nextOpen && goTo(nextOpen.id)}>Next Field</button></>}
      </div>
      {adopted && reqLeft === 0 && <p className="small muted">By selecting Finish Document, I agree to sign this agreement electronically with the signature and initials shown, dated {d.signing_date}.</p>}
    </div>
  </div>;
}

/** Save the signed copy: download to this device, or (phones, tablets and browsers that support it) the share sheet,
 *  where Google Drive, Files, email and so on can be chosen. Without a share sheet, how to put it in Google Drive. */
function SaveCopy({ url, title }: { url: string; title: string }) {
  const [msg, setMsg] = useState<string | null>(null);
  const fileName = `${title.replace(/[^\w .-]/g, '').trim() || 'Agreement'} - signed.pdf`;
  const canShareFiles = typeof navigator !== 'undefined' && typeof navigator.canShare === 'function'
    && (() => { try { return navigator.canShare({ files: [new File([''], 'x.pdf', { type: 'application/pdf' })] }); } catch { return false; } })();
  const share = async () => {
    setMsg(null);
    try {
      const blob = await (await fetch(url, { cache: 'no-store' })).blob();
      await navigator.share({ files: [new File([blob], fileName, { type: 'application/pdf' })], title: fileName });
    } catch (e) { if ((e as Error)?.name !== 'AbortError') setMsg('Could not open the save options. Use Download instead.'); }
  };
  return <div className="sign-save">
    <a className="btn sign-finish-btn" href={`${url}?download=1`} download={fileName}>⭳ Download to this device</a>
    {canShareFiles
      ? <button type="button" className="btn sign-save-btn" onClick={share}>☁ Save to Google Drive / Files…</button>
      : <small className="muted">To keep it in Google Drive: download it, then open drive.google.com and drag the file in (or choose New → File upload).</small>}
    <a className="btn-link" href={url} target="_blank" rel="noopener noreferrer">View it</a>
    {msg && <small className="bad-text">{msg}</small>}
  </div>;
}

/** The client's signed copy (link in the "Document Successfully Signed" email): read-only, sensitive values masked. */
export function SignedCopy() {
  const { token = '' } = useParams();
  const url = `/api/sign/copy/${token}/document.pdf`;
  return <div className="sign-page wide"><div className="sign-card wide">
    <div className="sign-head"><img className="sign-logo sm" src={logo} alt="Student Loans Solutions" /><span className="muted small">Your signed agreement</span></div>
    <h1>Your signed agreement</h1>
    <p className="small">This is your copy for your records. Sensitive numbers (SSN, card and ID numbers) are masked here; Student Loans Solutions keeps the complete signed original on file.</p>
    <SaveCopy url={url} title="Student Loans Solutions - Service Agreement" />
    <div className="sign-pdf"><Suspense fallback={<p className="muted">Loading…</p>}><PdfPages url={url} label="Signed agreement" /></Suspense></div>
  </div></div>;
}
