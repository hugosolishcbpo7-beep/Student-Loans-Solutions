import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api, when } from '../api';
import { Badge, ErrorNote, PageHeader, Panel, useLoad } from '../components/ui';
import { useApp } from '../state';
import SignatureManager from '../components/SignatureManager';

/** Self-service account security: MFA, recovery codes, verified phone, password, active sessions. */
export default function Account() {
  const sec = useLoad(() => api('/auth/security'));
  const sessions = useLoad(() => api('/auth/sessions'));
  const s = sec.data;
  return (
    <div>
      <PageHeader glyph="shield" title="My account & security" subtitle="Sentinel protects your sign-in with a password, a one-time PIN and recovery codes" />
      <ErrorNote error={sec.error} />
      {s && <div className="grid-2">
        <Panel title="Multi-factor authentication">
          <p>Status: {s.mfa_required ? <Badge tone="ok">required at every sign-in</Badge> : <Badge tone="warn">not required</Badge>}</p>
          <p className="muted small">After your password, a six-digit PIN is sent to your e-mail <b>or</b> phone (one channel per sign-in), valid 3 minutes, 5 attempts, single use.</p>
          {!s.mfa_required && <Reauth label="Require MFA for my account" endpoint="/auth/mfa/enable" onDone={sec.reload} />}
          {s.mfa_required && <p className="muted small">Only an administrator can turn MFA off.</p>}
        </Panel>
        <Panel title="Recovery codes">
          <p>{s.recovery_codes_issued === 0 ? 'No recovery codes issued yet.' : `${s.recovery_codes_remaining} unused code(s) remaining.`}</p>
          <p className="muted small">Use a code at sign-in if you cannot receive a PIN. Each code works once. Generating new codes cancels all earlier ones.</p>
          <RecoveryCodes onDone={sec.reload} />
        </Panel>
        <Panel title="Phone for SMS PINs">
          <p>Current: <b>{s.phone ?? 'none'}</b> {s.phone && (s.phone_verified ? <Badge tone="ok">verified</Badge> : <Badge tone="warn">not verified</Badge>)}</p>
          <PhoneEnrollment onDone={sec.reload} heldLocal={!s.external_delivery} />
        </Panel>
        <Panel title="Password"><PasswordChange onDone={sessions.reload} /></Panel>
      </div>}
      <MySignature />
      <Panel title="Active sessions">
        <table className="table compact"><thead><tr><th>Signed in</th><th>Last seen</th><th>Device</th><th>Status</th><th /></tr></thead>
          <tbody>{sessions.data?.map((x: any) => <tr key={x.id}><td>{when(x.created_at)}</td><td>{when(x.last_seen_at)}</td><td><small>{x.user_agent?.slice(0, 70) ?? '—'}</small></td>
            <td>{x.current ? <Badge tone="gold">this device</Badge> : x.revoked_at ? <Badge tone="muted">signed out</Badge> : new Date(x.expires_at) < new Date() ? <Badge tone="muted">expired</Badge> : <Badge tone="ok">active</Badge>}</td>
            <td>{!x.current && !x.revoked_at && new Date(x.expires_at) > new Date() && <button className="btn sm" onClick={async () => { await api(`/auth/sessions/${x.id}/revoke`, { body: {} }); sessions.reload(); }}>Sign out</button>}</td></tr>)}</tbody></table>
      </Panel>
    </div>
  );
}

function Reauth({ label, endpoint, onDone }: { label: string; endpoint: string; onDone: () => void }) {
  const [pw, setPw] = useState(''); const [err, setErr] = useState<unknown>(null);
  return <form className="row wrap" onSubmit={async (e) => { e.preventDefault(); setErr(null); try { await api(endpoint, { body: { password: pw } }); setPw(''); onDone(); } catch (x) { setErr(x); } }}>
    <input type="password" aria-label="Current password" placeholder="Current password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />
    <button className="btn btn-gold" disabled={!pw}>{label}</button><ErrorNote error={err} /></form>;
}

function RecoveryCodes({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState(''); const [codes, setCodes] = useState<string[] | null>(null); const [err, setErr] = useState<unknown>(null);
  if (codes) return <div className="recovery-codes"><p className="ok-text">Store these now — they will not be shown again.</p><ol>{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ol>
    <div className="row"><button className="btn" onClick={() => navigator.clipboard?.writeText(codes.join('\n'))}>Copy</button><button className="btn btn-ghost" onClick={() => { setCodes(null); onDone(); }}>I have saved them</button></div></div>;
  return <form className="row wrap" onSubmit={async (e) => { e.preventDefault(); setErr(null); try { setCodes((await api('/auth/recovery-codes', { body: { password: pw } })).codes); setPw(''); } catch (x) { setErr(x); } }}>
    <input type="password" aria-label="Current password for recovery codes" placeholder="Current password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />
    <button className="btn btn-gold" disabled={!pw}>Generate new codes</button><ErrorNote error={err} /></form>;
}

function PhoneEnrollment({ onDone, heldLocal }: { onDone: () => void; heldLocal: boolean }) {
  const [phone, setPhone] = useState(''); const [ch, setCh] = useState<any>(null); const [pin, setPin] = useState(''); const [err, setErr] = useState<unknown>(null); const [ok, setOk] = useState('');
  return ch ? <form className="stack" onSubmit={async (e) => { e.preventDefault(); setErr(null); try { await api('/auth/phone/verify', { body: { challenge_id: ch.challenge_id, pin } }); setCh(null); setPin(''); setPhone(''); setOk('Phone verified and saved'); onDone(); } catch (x) { setErr(x); } }}>
    <p className="small">A PIN was sent to the new number{heldLocal ? ' (external SMS is disabled here; the operator reads it from the encrypted local outbox)' : ''}.</p>
    <input inputMode="numeric" maxLength={6} aria-label="PIN sent to new phone" placeholder="Six-digit PIN" value={pin} onChange={(e) => setPin(e.target.value)} />
    <div className="row"><button className="btn btn-gold" disabled={pin.length !== 6}>Verify number</button><button type="button" className="btn btn-ghost" onClick={() => setCh(null)}>Cancel</button></div><ErrorNote error={err} /></form>
    : <form className="row wrap" onSubmit={async (e) => { e.preventDefault(); setErr(null); setOk(''); try { setCh(await api('/auth/phone', { body: { phone } })); } catch (x) { setErr(x); } }}>
      <input aria-label="New phone number" placeholder="+15550102020" value={phone} onChange={(e) => setPhone(e.target.value)} />
      <button className="btn" disabled={phone.length < 8}>Send verification PIN</button>{ok && <span className="ok-text">{ok}</span>}<ErrorNote error={err} /></form>;
}

function PasswordChange({ onDone }: { onDone: () => void }) {
  const [cur, setCur] = useState(''); const [n1, setN1] = useState(''); const [n2, setN2] = useState(''); const [err, setErr] = useState<unknown>(null); const [ok, setOk] = useState('');
  return <form className="stack" onSubmit={async (e) => { e.preventDefault(); setErr(null); setOk(''); try { const r = await api('/auth/password', { body: { current_password: cur, new_password: n1 } }); setCur(''); setN1(''); setN2(''); setOk(`Password changed. ${r.other_sessions_revoked} other session(s) signed out.`); onDone(); } catch (x) { setErr(x); } }}>
    <input type="password" aria-label="Current password" placeholder="Current password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} />
    <input type="password" aria-label="New password" placeholder="New password (12+ characters)" autoComplete="new-password" value={n1} onChange={(e) => setN1(e.target.value)} />
    <input type="password" aria-label="Confirm new password" placeholder="Confirm new password" autoComplete="new-password" value={n2} onChange={(e) => setN2(e.target.value)} />
    {n2 && n1 !== n2 && <small className="err">Passwords do not match</small>}
    <button className="btn btn-gold" disabled={!cur || n1.length < 12 || n1 !== n2}>Change password</button>{ok && <p className="ok-text" role="status">{ok}</p>}<ErrorNote error={err} /></form>;
}

/** My signature: adopt a signature once; optionally authorize it to be applied automatically to the service agreements of
 *  clients assigned to me (applied when the client signs, dated that day). Also the closing of emails sent to my clients. */
function MySignature() {
  const { me, refresh } = useApp();
  const sig = useLoad(() => api<any>('/auth/signature'), [me?.user.id]);
  const [open, setOpen] = useState(false); const [auto, setAuto] = useState<boolean | null>(null);
  const [emailSig, setEmailSig] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null); const [msg, setMsg] = useState(''); const [busy, setBusy] = useState(false);
  const cur = sig.data;
  const autoOn = auto ?? (cur?.auto_sign ?? true);
  const emailText = emailSig ?? cur?.email_signature ?? '';
  const save = async (body: any, ok: string) => { setErr(null); setMsg(''); setBusy(true); try { await api('/auth/signature', { method: 'PUT', body }); setMsg(ok); setOpen(false); setAuto(null); sig.reload(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  const saveEmail = async () => { setErr(null); setMsg(''); try { await api('/auth/email-signature', { method: 'PUT', body: { email_signature: emailText } }); setEmailSig(null); setMsg('Email signature saved'); sig.reload(); } catch (e) { setErr(e); } };
  const remove = async () => { if (!window.confirm('Remove your adopted signature? Agreements for your clients will then need your countersignature in the Agreement Center.')) return; try { await api('/auth/signature', { method: 'DELETE' }); setMsg('Signature removed'); sig.reload(); } catch (e) { setErr(e); } };
  const { hash } = useLocation(); const here = useRef<HTMLDivElement>(null);
  useEffect(() => { if (hash === '#my-signature' && sig.data !== undefined) setTimeout(() => here.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); }, [hash, sig.data]);
  return <div id="my-signature" ref={here} className={hash === '#my-signature' ? 'spotlight' : undefined}><Panel title="My signature">
    <p className="small">Signed in as <b>{me?.user.display_name}</b> <span className="muted">({me?.user.email})</span> — the signature below belongs to this account.</p>
    <NameEditor />
    {!(cur?.signature_image && cur?.auto_sign) && <div className="error-note" role="status"><strong>Action needed:</strong> adopt your signature with “Apply my signature automatically” on. Agreements you send carry it already, so the client only signs their part — until then they cannot be sent.</div>}
    <p className="muted small">Your signature as the agent who closes the deal. When automatic signing is on, it is applied to the service agreement of every client assigned to you the moment the client signs, dated that day — no countersigning needed.</p>
    {cur?.signature_image ? <div className="stack">
      <div className="row"><div className="mysig-preview"><img src={cur.signature_image} alt={`Adopted signature of ${cur.signature_name}`} /></div>
        {cur.initials_image && <div className="mysig-preview ini"><img src={cur.initials_image} alt="Adopted initials" /></div>}</div>
      <small className="muted">Adopted {when(cur.adopted_at)} · {cur.style === 'drawn' ? 'drawn' : 'typed'}{cur.auto_sign ? ` · automatic signing authorized ${when(cur.auto_sign_authorized_at)}` : ' · automatic signing off'}</small>
      <label className="check"><input type="checkbox" checked={autoOn} onChange={(e) => setAuto(e.target.checked)} /> Apply my signature automatically to the agreements of clients assigned to me</label>
      <div className="row"><button className="btn sm" onClick={() => setOpen(true)}>Change signature</button>
        {auto !== null && auto !== cur.auto_sign && <button className="btn sm btn-gold" disabled={busy} onClick={() => save({ signature_name: cur.signature_name, signature_image: cur.signature_image, style: cur.style, auto_sign: autoOn }, autoOn ? 'Automatic signing turned on' : 'Automatic signing turned off')}>Save</button>}
        <button className="btn sm btn-ghost" onClick={remove}>Remove</button></div>
    </div> : <div className="stack"><p>No signature adopted yet.</p>
      <label className="check"><input type="checkbox" checked={autoOn} onChange={(e) => setAuto(e.target.checked)} /> Apply my signature automatically to the agreements of clients assigned to me</label>
      <button className="btn btn-gold" onClick={() => setOpen(true)}>Create my signature</button></div>}
    <h4>Email signature</h4>
    <p className="muted small">The closing of the signing emails sent to your clients (for example your name, title, phone and email). Without it, emails close with your name and Student Loans Solutions.</p>
    <textarea aria-label="Email signature" rows={4} maxLength={600} value={emailText} onChange={(e) => setEmailSig(e.target.value)} placeholder={`${me?.user.display_name ?? 'Your name'}\nStudent Loans Solutions\n(619) 000-0000 · you@studentloanssolutions.com`} />
    <div className="row"><button className="btn sm" disabled={emailSig === null} onClick={saveEmail}>Save email signature</button></div>
    {msg && <small className="ok-text" role="status">{msg}</small>}<ErrorNote error={err ?? sig.error} />
    {open && me && <SignatureManager defaultName={me.user.display_name} title="Adopt my signature" busy={busy} nameHint={`Pre-filled with your name on this account (${me.user.email}). If you change it, your name changes everywhere: agreements, emails and assignments.`}
      onAdopt={async (a) => {
        // the signature must carry the account's name; a different name updates the account name first (confirmed)
        if (a.name.trim().toLowerCase() !== me.user.display_name.trim().toLowerCase()) {
          if (!window.confirm(`Change your name everywhere from "${me.user.display_name}" to "${a.name}"?

Agreements, emails and assignments will show "${a.name}". Your login stays the same.`)) return;
          setBusy(true); setErr(null);
          try { await api('/auth/profile', { method: 'PUT', body: { display_name: a.name } }); await refresh(); } catch (e) { setErr(e); setBusy(false); return; }
        }
        await save({ signature_name: a.name, signature_image: a.image, initials_image: a.initialsImage, style: a.style, auto_sign: autoOn }, autoOn ? 'Signature adopted — it is applied automatically to your clients\u2019 agreements' : 'Signature adopted');
      }} onCancel={() => setOpen(false)} />}
  </Panel></div>;
}

/** Your name as it appears everywhere (agreements, emails, assignments). The login username stays the same. */
function NameEditor() {
  const { me, refresh } = useApp();
  const [name, setName] = useState<string | null>(null); const [err, setErr] = useState<unknown>(null); const [msg, setMsg] = useState('');
  const cur = me?.user.display_name ?? '';
  const val = name ?? cur;
  const save = async () => {
    if (val.trim() !== cur && !window.confirm(`Show your name as “${val.trim()}” everywhere in the system? Your adopted signature is tied to your name, so you will adopt it again.`)) return;
    setErr(null); setMsg('');
    try { await api('/auth/profile', { method: 'PUT', body: { display_name: val.trim() } }); setName(null); setMsg('Name saved'); await refresh(); } catch (e) { setErr(e); }
  };
  return <div className="stack">
    <label className="field"><span>Your name (shown on agreements, emails and assignments)</span><input aria-label="Your name" value={val} onChange={(e) => setName(e.target.value)} /></label>
    <div className="row"><button className="btn sm" disabled={name === null || val.trim().length < 2 || val.trim() === cur} onClick={save}>Save name</button>{msg && <small className="ok-text" role="status">{msg}</small>}</div>
    <ErrorNote error={err} />
  </div>;
}
