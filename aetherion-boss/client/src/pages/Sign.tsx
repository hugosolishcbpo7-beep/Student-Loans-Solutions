import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../api';
import { ErrorNote } from '../components/ui';

const PdfPages = lazy(() => import('../components/PdfPages'));

/** Public signing page — reached only through a one-time link. No login, no navigation into the platform. */
export default function Sign() {
  const { token = '' } = useParams();
  const [d, setD] = useState<any>(null); const [err, setErr] = useState<unknown>(null);
  const [agree, setAgree] = useState(false); const [ack, setAck] = useState(false);
  const [chosen, setChosen] = useState<Record<string, boolean>>({}); const [name, setName] = useState(''); const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<any>(null);
  const pad = useRef<HTMLCanvasElement>(null); const drawn = useRef(false);
  const load = () => api(`/sign/${token}`).then((x) => { setD(x); setChosen(Object.fromEntries(x.points.map((p: any) => [p.id, false]))); }).catch(setErr);
  useEffect(() => { load(); }, [token]);  
  useEffect(() => {
    const c = pad.current; if (!c) return; const g = c.getContext('2d')!; g.lineWidth = 2.2; g.lineCap = 'round'; g.strokeStyle = '#0d1f73';
    let down = false;
    const pos = (e: PointerEvent) => { const r = c.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height]; };
    const dn = (e: PointerEvent) => { down = true; const [x, y] = pos(e); g.beginPath(); g.moveTo(x, y); c.setPointerCapture(e.pointerId); };
    const mv = (e: PointerEvent) => { if (!down) return; const [x, y] = pos(e); g.lineTo(x, y); g.stroke(); drawn.current = true; };
    const up = () => { down = false; };
    c.addEventListener('pointerdown', dn); c.addEventListener('pointermove', mv); c.addEventListener('pointerup', up);
    return () => { c.removeEventListener('pointerdown', dn); c.removeEventListener('pointermove', mv); c.removeEventListener('pointerup', up); };
  }, [d?.signer?.consented]);
  const consent = async () => { setErr(null); try { await api(`/sign/${token}/consent`, { body: { agree_electronic_records: true, acknowledge_disclosures: true } }); await load(); } catch (e) { setErr(e); } };
  const sign = async () => {
    setErr(null); setBusy(true);
    try {
      const points = Object.entries(chosen).filter(([, v]) => v).map(([k]) => k);
      const image = drawn.current ? pad.current!.toDataURL('image/png') : undefined;
      setDone(await api(`/sign/${token}/sign`, { body: { intent: true, signature_name: name, signature_image: image, points } }));
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const [declined, setDeclined] = useState(false);
  const decline = async () => {
    if (!confirm('Decline to sign this agreement? The link will stop working and Student Loans Solutions will be notified.')) return;
    const reason = prompt('Optional: tell us why you are declining') ?? '';
    setErr(null); setBusy(true);
    try { await api(`/sign/${token}/decline`, { body: reason.trim() ? { reason: reason.trim() } : {} }); setDeclined(true); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  if (declined) return <div className="sign-page"><div className="sign-card"><h1>You declined this agreement</h1><p>Nothing was signed. This link no longer works. Contact Student Loans Solutions if you change your mind; they can prepare a new agreement.</p></div></div>;
  if (err && !d) return <div className="sign-page"><div className="sign-card"><h1>Signing link unavailable</h1><ErrorNote error={err} /><p>Please contact Student Loans Solutions for a new link.</p></div></div>;
  if (!d) return <div className="sign-page"><div className="sign-card"><p>Loading your agreement…</p></div></div>;
  const requiredOk = d.points.filter((p: any) => p.required).every((p: any) => chosen[p.id]);
  return (
    <div className="sign-page">
      <div className="sign-card">
        <div className="sign-brand"><b>{d.business ?? 'Student Loans Solutions'}</b><small>Secure electronic signing · Aetherion Agreement Center</small></div>
        <h1>{d.packet.title}</h1>
        {done || d.signer.signed_at ? <div className="sign-done"><h2>Thank you — your signature is recorded.</h2><p>{done?.status === 'completed' || d.packet.status === 'completed' ? 'The agreement is complete. Student Loans Solutions will provide your signed copy.' : 'Student Loans Solutions will countersign and provide your signed copy.'}</p><p className="muted small">Keep the Notice of Cancellation page: you may cancel within 3 business days (5 in Alaska).</p></div> : <>
          <section className="disclosures"><h3>Important disclosures</h3><ul>{d.disclosures.map((x: string) => <li key={x}>{x}</li>)}</ul></section>
          <section><h3>Review the full agreement ({d.template.pages} pages)</h3>
            {/* drawn in the page (works on phones and in browsers set to download PDFs); the link opens the same PDF */}
            <div className="sign-pdf"><Suspense fallback={<p className="muted">Loading the agreement…</p>}><PdfPages url={`/api/sign/${token}/document.pdf`} label="Agreement document" /></Suspense></div>
            <p><a className="btn sm" href={`/api/sign/${token}/document.pdf`} target="_blank" rel="noopener noreferrer">Open / download the full agreement (PDF)</a></p>
            <p className="muted small">Sensitive numbers are masked in this preview. Document fingerprint {d.template.source_sha256.slice(0, 16)}… · packet {d.packet.snapshot_sha256.slice(0, 16)}…</p>
            <details><summary>Your information on file</summary><table className="table compact"><tbody>{d.values.map((v: any) => <tr key={v.label}><td>{v.label}</td><td>{v.value}</td></tr>)}</tbody></table></details>
          </section>
          {!d.signer.consented ? <section><h3>Consent to electronic records</h3>
            <label className="check block"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> {d.consent_text}</label>
            <label className="check block"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I have read the disclosures above, including the arbitration clause, class action waiver and limitation of liability.</label>
            <button className="btn btn-gold" disabled={!agree || !ack} onClick={consent}>Continue to signing</button></section>
          : <section><h3>Sign each section</h3>
            <ul className="sign-points">{d.points.map((p: any) => <li key={p.id}><label className="check"><input type="checkbox" checked={!!chosen[p.id]} onChange={(e) => setChosen({ ...chosen, [p.id]: e.target.checked })} />
              <span><b>{p.title}</b> <small className="muted">page {p.page}{p.required ? '' : ' · optional'}</small>{p.note && <small className="block">{p.note}</small>}</span></label></li>)}</ul>
            <p className="small">Not signed now: {d.not_signed.map((n: any) => `${n.title} — ${n.reason}`).join(' ')}</p>
            <label className="field"><span>Type your full legal name: <b>{d.signer.name}</b></span><input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
            <div className="sig-pad-wrap"><span className="muted small">Draw your signature (optional)</span><canvas ref={pad} width={560} height={140} className="sig-pad" /><button className="btn btn-ghost sm" onClick={() => { const c = pad.current!; c.getContext('2d')!.clearRect(0, 0, c.width, c.height); drawn.current = false; }}>Clear</button></div>
            <button className="btn btn-gold big" disabled={busy || !requiredOk || !name} onClick={sign}>I agree and sign the checked sections</button>
            {!requiredOk && <p className="muted small">Check every required section to continue.</p>}
          </section>}
          <ErrorNote error={err} />
          <p className="small muted sign-decline">Not ready to sign? <button type="button" className="btn-link" disabled={busy} onClick={decline}>Decline to sign</button></p>
        </>}
      </div>
    </div>
  );
}
