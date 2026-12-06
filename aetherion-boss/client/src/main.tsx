import { StrictMode, Suspense, lazy, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import '@fontsource/cinzel/500.css'; import '@fontsource/cinzel/700.css';
import '@fontsource/inter/400.css'; import '@fontsource/inter/500.css'; import '@fontsource/inter/600.css';
import '@fontsource/jetbrains-mono/400.css';
import './styles.css';
import { AppProvider, useApp } from './state';
import { api, ApiError } from './api';
import { Glyph3D, ErrorNote, Badge, statusTone } from './components/ui';
import { Globe } from './components/Globe';
import { webglAvailable } from './three/support';
import { CommandPalette, NotificationBell } from './components/CommandBar';

const MissionControl = lazy(() => import('./pages/MissionControl'));
const CRM = lazy(() => import('./pages/CRM'));
const Marketing = lazy(() => import('./pages/Marketing'));
const Tasks = lazy(() => import('./pages/Tasks'));
const Designer = lazy(() => import('./pages/Designer'));
const Records = lazy(() => import('./pages/Records'));
const SunStudio = lazy(() => import('./pages/SunStudio'));
const Finance = lazy(() => import('./pages/Finance'));
const Sentinel = lazy(() => import('./pages/Sentinel'));
const Tenants = lazy(() => import('./pages/Tenants'));
const Portfolio = lazy(() => import('./pages/Portfolio'));
const Invoices = lazy(() => import('./pages/Invoices'));
const Documents = lazy(() => import('./pages/Documents'));
const Approvals = lazy(() => import('./pages/Approvals'));
const Agreements = lazy(() => import('./pages/Agreements'));
const Sign = lazy(() => import('./pages/Sign'));
const Workforce = lazy(() => import('./pages/Workforce'));
const Cases = lazy(() => import('./pages/Cases'));
const ClientFile = lazy(() => import('./pages/ClientFile'));
const CRMPortfolio = lazy(() => import('./pages/CRMPortfolio'));
const CRMM = () => import('./pages/CRMModules');
const CrmGuidelines = lazy(() => CRMM().then((m) => ({ default: m.CrmGuidelines })));
const CrmCalendar = lazy(() => CRMM().then((m) => ({ default: m.CrmCalendar })));
const CrmBilling = lazy(() => CRMM().then((m) => ({ default: m.CrmBilling })));
const CrmSms = lazy(() => CRMM().then((m) => ({ default: m.CrmSms })));
const CrmReports = lazy(() => CRMM().then((m) => ({ default: () => <m.CrmReports /> })));
const CrmInsights = lazy(() => CRMM().then((m) => ({ default: () => <m.CrmReports insights /> })));
const Account = lazy(() => import('./pages/Account'));
const BPO = lazy(() => import('./pages/BPO'));
const Academy = lazy(() => import('./pages/Academy'));
const P = () => import('./pages/Portals');
const EmployeePortal = lazy(() => P().then((m) => ({ default: m.EmployeePortal })));
const CustomerPortal = lazy(() => P().then((m) => ({ default: m.CustomerPortal })));
const BpoClientPortal = lazy(() => P().then((m) => ({ default: m.BpoClientPortal })));
const StudentPortal = lazy(() => P().then((m) => ({ default: m.StudentPortal })));
const ActivatePortal = lazy(() => P().then((m) => ({ default: m.ActivatePortal })));
const VerifyCertificate = lazy(() => P().then((m) => ({ default: m.VerifyCertificate })));
const PortalInbox = lazy(() => P().then((m) => ({ default: m.PortalInbox })));

const NAV: { group: string; items: { to: string; label: string; perm?: string; tenant?: boolean }[] }[] = [
  { group: 'Command', items: [{ to: '/', label: 'Mission Control' }, { to: '/my', label: 'My Workspace', perm: 'portal.employee', tenant: true }, { to: '/tenants', label: 'Tenants & Businesses' }, { to: '/portfolio', label: 'Portfolio & Entities', perm: 'tenant.manage', tenant: true },{ to: '/approvals', label: 'Approvals', tenant: true }] },
  { group: 'Business', items: [{ to: '/crm', label: 'CRM', perm: 'crm.read', tenant: true }, { to: '/cases', label: 'Applications & Cases', perm: 'cases.read', tenant: true }, { to: '/marketing', label: 'Marketing', perm: 'crm.read', tenant: true }, { to: '/tasks', label: 'Tasks', perm: 'tasks.read', tenant: true }, { to: '/portal-inbox', label: 'Client Portal Inbox', perm: 'portal.manage', tenant: true }, { to: '/agreements', label: 'Agreement Center', perm: 'agreements.read', tenant: true }, { to: '/documents', label: 'Documents', perm: 'docs.read', tenant: true }, { to: '/finance', label: 'Finance', perm: 'finance.read', tenant: true }, { to: '/invoices', label: 'Invoices & Bills', perm: 'finance.read', tenant: true }] },
  { group: 'Operations', items: [{ to: '/workforce', label: 'Workforce Assurance', perm: 'workforce.read', tenant: true }, { to: '/bpo', label: 'BPO Operations', perm: 'bpo.read', tenant: true }, { to: '/academy', label: 'MCA Academy', perm: 'academy.learn', tenant: true }] },
  { group: 'Platform', items: [{ to: '/designer', label: 'System Designer', perm: 'designer.read' }, { to: '/sun-studio', label: 'Sun Studio' }, { to: '/sentinel', label: 'Sentinel', perm: 'sentinel.read' }] },
];

function Login() {
  const { refresh, me } = useApp();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [err, setErr] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<any>(null); const [pin, setPin] = useState('');
  const mfaPending = me && !me.mfa_verified;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await api('/auth/login', { body: { email, password } }); await refresh(); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  const requestPin = async (channel: 'email' | 'sms') => { setErr(null); try { setChallenge(await api('/auth/pin/request', { body: { channel } })); } catch (x) { setErr(x); } };
  const verify = async (e: React.FormEvent) => { e.preventDefault(); setErr(null); try { await api('/auth/pin/verify', { body: { challenge_id: challenge.challenge_id, pin } }); await refresh(); } catch (x) { setErr(x); } };
  const [forgot, setForgot] = useState(false); const [sent, setSent] = useState<string | null>(null);
  const requestReset = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { const r = await api<{ message: string }>('/auth/password-reset/request', { body: { email } }); setSent(r.message); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <div className="login">
      <div className="login-bg"><Globe nodes={[]} height="100%" /></div>
      <img className="login-art" src="/brand/aetherion-boss-hero.webp" alt="Aetherion BOSS — Business Operating System Superplatform by Solis Software Development" />
      <div className="login-card">
        <Glyph3D kind="emblem" size={120} />
        <h1 className="brand">AETHERION</h1>
        <p className="brand-sub">Business Operating System · Solis Software Development</p>
        {!mfaPending && forgot ? (
          sent ? (
            <div className="stack"><p role="status">{sent}</p><button className="btn" onClick={() => { setForgot(false); setSent(null); }}>Back to sign in</button></div>
          ) : (
            <form onSubmit={requestReset} className="stack">
              <p>Enter your account email. If it belongs to an active account, a single-use reset link valid for 30 minutes is sent to it.</p>
              <label className="field"><span>Email</span><input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></label>
              <button className="btn btn-gold" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</button>
              <button type="button" className="btn" onClick={() => { setForgot(false); setErr(null); }}>Back to sign in</button>
            </form>
          )
        ) : !mfaPending ? (
          <form onSubmit={submit} className="stack">
            <label className="field"><span>Email</span><input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
            <label className="field"><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
            <button className="btn btn-gold" disabled={busy}>{busy ? 'Verifying…' : 'Enter Command Center'}</button>
            <button type="button" className="btn-link" onClick={() => { setForgot(true); setErr(null); }}>Forgot your password?</button>
          </form>
        ) : !challenge ? (
          <div className="stack">
            <p>Choose where to receive your six-digit PIN. It is sent to one channel only and expires in 3 minutes.</p>
            <div className="row"><button className="btn" onClick={() => requestPin('email')}>Email</button><button className="btn" onClick={() => requestPin('sms')}>SMS</button></div>
            <RecoveryCodeLogin onDone={refresh} />
          </div>
        ) : (
          <form onSubmit={verify} className="stack">
            <p>PIN sent via <b>{challenge.channel}</b>. {challenge.delivery === 'held_local' && <span className="muted">External delivery is disabled on this installation; the operator retrieves it from the encrypted local outbox.</span>}</p>
            <label className="field"><span>Six-digit PIN</span><input inputMode="numeric" pattern="\d{6}" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value)} autoFocus required /></label>
            <button className="btn btn-gold">Verify</button>
          </form>
        )}
        <ErrorNote error={err} />
      </div>
    </div>
  );
}

/** Public page opened from the reset email. The token is in the URL fragment, so it is never sent in request logs or Referer. */
function ResetPassword() {
  // Captured once: the fragment is removed from the address bar below, and later re-renders must keep the token.
  const [token] = useState(() => window.location.hash.slice(1));
  const [pw, setPw] = useState(''); const [pw2, setPw2] = useState('');
  const [err, setErr] = useState<unknown>(null); const [busy, setBusy] = useState(false); const [done, setDone] = useState(false);
  useEffect(() => { if (token) history.replaceState(null, '', window.location.pathname); }, [token]); // remove the token from the address bar
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    if (pw !== pw2) { setErr(new Error('The two passwords do not match.')); return; }
    setBusy(true);
    try { await api('/auth/password-reset/complete', { body: { token, new_password: pw } }); setDone(true); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <div className="login">
      <div className="login-card">
        <Glyph3D kind="emblem" size={96} />
        <h1 className="brand">AETHERION</h1>
        <p className="brand-sub">Choose a new password</p>
        {!token ? <p>This reset link is incomplete. Request a new one from the sign-in page.</p>
          : done ? (
            <div className="stack"><p role="status">Your password has been changed and every existing session was signed out. Sign in with the new password; your verification PIN is still required.</p><a className="btn btn-gold" href="/">Go to sign in</a></div>
          ) : (
            <form onSubmit={submit} className="stack">
              <label className="field"><span>New password (at least 12 characters)</span><input type="password" autoComplete="new-password" minLength={12} value={pw} onChange={(e) => setPw(e.target.value)} required autoFocus /></label>
              <label className="field"><span>Repeat new password</span><input type="password" autoComplete="new-password" minLength={12} value={pw2} onChange={(e) => setPw2(e.target.value)} required /></label>
              <button className="btn btn-gold" disabled={busy}>{busy ? 'Saving…' : 'Set new password'}</button>
            </form>
          )}
        <ErrorNote error={err} />
      </div>
    </div>
  );
}

function SunPill() {
  const [s, setS] = useState<any>(null);
  useEffect(() => { const load = () => api('/sunstudio/status').then(setS).catch(() => {}); load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, []);
  const st = s?.sunstudio?.state ?? 'checking';
  return <NavLink to="/sun-studio" className="sun-pill" title={s?.sunstudio?.detail}>Sun Studio <Badge tone={statusTone(st)}>{st}</Badge></NavLink>;
}

/** App-wide dimensional backdrop (own low-power WebGL layer); pulses on navigation; hidden on Mission Control (which has its own scene). */
function HoloBackdrop() {
  const { quality, reducedMotion } = useApp(); const loc = useLocation();
  const ref = useRef<HTMLDivElement>(null); const bd = useRef<{ pulse(): void; dispose(): void } | null>(null);
  const on = quality === 'high' && webglAvailable() && loc.pathname !== '/';
  useEffect(() => {
    if (!on || !ref.current) return; let dead = false;
    import('./three/Backdrop').then(({ Backdrop }) => { if (!dead && ref.current) bd.current = new Backdrop(ref.current, reducedMotion); });
    return () => { dead = true; bd.current?.dispose(); bd.current = null; };
  }, [on, reducedMotion]);
  useEffect(() => { bd.current?.pulse(); }, [loc.pathname]);
  return on ? <div ref={ref} className="holo-backdrop" aria-hidden /> : null;
}

function RecoveryCodeLogin({ onDone }: { onDone: () => Promise<unknown> | void }) {
  const [open, setOpen] = useState(false); const [code, setCode] = useState(''); const [err, setErr] = useState<unknown>(null);
  if (!open) return <button type="button" className="link small" onClick={() => setOpen(true)}>Lost access to email and phone? Use a recovery code</button>;
  return <form className="stack" onSubmit={async (e) => { e.preventDefault(); setErr(null); try { await api('/auth/mfa/recovery', { body: { code } }); await onDone(); } catch (x) { setErr(x); } }}>
    <label className="field"><span>Recovery code</span><input value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXXX-XXXXX" autoComplete="one-time-code" autoFocus /></label>
    <button className="btn btn-gold" disabled={code.replace(/[^A-Za-z0-9]/g, '').length !== 10}>Use recovery code</button><ErrorNote error={err} /></form>;
}

/** Escape closes the topmost drawer/modal by activating its own Close/Cancel control (so each dialog's cleanup runs). */
function useEscapeClosesDialogs() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.palette')) return;
      const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')]; const top = dialogs[dialogs.length - 1]; if (!top) return;
      const btn = [...top.querySelectorAll<HTMLButtonElement>('button')].find((b) => /^(close|cancel|×)$/i.test((b.innerText || b.getAttribute('aria-label') || '').trim()));
      if (btn) { e.preventDefault(); btn.click(); }
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** Every disabled action explains itself: buttons disabled without a specific reason get a clear default hint. */
function useDisabledHints() {
  useEffect(() => {
    const HINT = 'Not available yet: complete the required fields or prerequisites above';
    const apply = () => document.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
      if (b.disabled && !b.title) { b.title = HINT; b.dataset.autoHint = '1'; }
      else if (!b.disabled && b.dataset.autoHint) { b.removeAttribute('title'); delete b.dataset.autoHint; }
    });
    apply(); const mo = new MutationObserver(apply); mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] });
    return () => mo.disconnect();
  }, []);
}

function Shell() {
  useEscapeClosesDialogs();
  const app = useApp(); const nav = useNavigate();
  const { me, tenantId, setTenantId, can, quality, setQuality, reducedMotion, setReducedMotion, branding, logout } = app;
  if (!me) return null;
  const tenantName = me.tenants.find((t) => t.id === tenantId)?.name;
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="sidebar-brand" onClick={() => nav('/')}><Glyph3D kind="emblem" size={44} /><div><b>{branding?.product_name ?? 'Aetherion BOSS'}</b><small>{branding?.tagline ?? 'Business Operating System'}</small></div></div>
        <nav>{NAV.map((g) => <div key={g.group} className="nav-group"><div className="nav-group-title">{g.group}</div>
          {g.items.filter((i) => (!i.perm || can(i.perm)) && (!i.tenant || tenantId)).map((i) => <NavLink key={i.to} to={i.to} end={i.to === '/'} className="nav-item">{i.label}</NavLink>)}</div>)}</nav>
        <div className="sidebar-foot">
          <label className="field compact"><span>3D</span><select aria-label="3D quality" value={quality} onChange={(e) => setQuality(e.target.value as any)}><option value="high">High detail</option><option value="low">Performance</option><option value="off">Off (2D)</option></select></label>
          <label className="check"><input type="checkbox" checked={reducedMotion} onChange={(e) => setReducedMotion(e.target.checked)} /> Reduced motion</label>
        </div>
      </aside>
      <div className="main">
        <HoloBackdrop />
        <div className="topbar">
          {me.platform ? (
            <label className="tenant-select">Acting in
              <select aria-label="Acting tenant" value={tenantId ?? ''} onChange={(e) => { setTenantId(e.target.value || null); nav('/'); }}>
                <option value="">Platform (all tenants)</option>
                {me.tenants.map((t) => <option key={t.id} value={t.id}>{t.name}{t.is_demo ? ' (DEMO)' : ''}</option>)}
              </select></label>
          ) : <span className="tenant-name">{tenantName}</span>}
          <button className="search-trigger" onClick={() => window.dispatchEvent(new Event('aeth:palette'))} aria-label="Search and quick actions"><span>Search or jump to…</span><kbd>Ctrl K</kbd></button>
          <div className="spacer" />
          <SunPill />
          <NotificationBell />
          <span className="user"><NavLink to="/account" className="user-link" title="My account & security">{me.user.display_name}</NavLink>{me.platform && <Badge tone="gold">Platform owner</Badge>}</span>
          <button className="btn btn-ghost" onClick={logout}>Sign out</button>
        </div>
        <CommandPalette entries={NAV.flatMap((g) => g.items.filter((i) => (!i.perm || can(i.perm)) && (!i.tenant || tenantId)).map((i) => ({ to: i.to, label: i.label, group: g.group })))} />
        <main className="content" key={tenantId ?? 'platform'}>
          <Suspense fallback={<div className="loading"><Glyph3D kind="emblem" size={96} /></div>}>
            <Routes>
              <Route path="/" element={<MissionControl />} />
              <Route path="/tenants" element={<Tenants />} />
              <Route path="/portfolio" element={<Portfolio />} />
              <Route path="/invoices" element={<Invoices />} />
              <Route path="/crm" element={<CRM />} />
              <Route path="/crm/clients/:id" element={<ClientFile />} />
              <Route path="/crm/portfolio/:view" element={<CRMPortfolio />} />
              <Route path="/crm/guidelines" element={<CrmGuidelines />} />
              <Route path="/crm/calendar" element={<CrmCalendar />} />
              <Route path="/crm/billing" element={<CrmBilling />} />
              <Route path="/crm/sms" element={<CrmSms />} />
              <Route path="/crm/reports" element={<CrmReports />} />
              <Route path="/crm/insights" element={<CrmInsights />} />
              <Route path="/marketing" element={<Marketing />} />
              <Route path="/tasks" element={<Tasks />} />
              <Route path="/documents" element={<Documents />} />
              <Route path="/finance" element={<Finance />} />
              <Route path="/designer" element={<Designer />} />
              <Route path="/records/:entity" element={<Records />} />
              <Route path="/sun-studio" element={<SunStudio />} />
              <Route path="/sentinel" element={<Sentinel />} />
              <Route path="/approvals" element={<Approvals />} />
              <Route path="/agreements" element={<Agreements />} />
              <Route path="/workforce" element={<Workforce />} />
              <Route path="/cases" element={<Cases />} />
              <Route path="/account" element={<Account />} />
              <Route path="/bpo" element={<BPO />} />
              <Route path="/academy" element={<Academy />} />
              <Route path="/my" element={<EmployeePortal />} />
              <Route path="/portal-inbox" element={<PortalInbox />} />
              <Route path="*" element={<Navigate to="/" />} />
            </Routes>
          </Suspense>
        </main>
      </div>
    </div>
  );
}

function Root() {
  const { me, loading } = useApp(); useDisabledHints();
  const path = window.location.pathname;
  if (path === '/reset-password') return <ResetPassword />;
  if (path.startsWith('/sign/') || path.startsWith('/portal/activate/') || path.startsWith('/verify/'))
    return <Suspense fallback={null}><Routes><Route path="/sign/:token" element={<Sign />} /><Route path="/portal/activate/:token" element={<ActivatePortal />} /><Route path="/verify/:serial" element={<VerifyCertificate />} /></Routes></Suspense>;
  if (loading) return <div className="loading"><Glyph3D kind="emblem" size={110} /></div>;
  if (!me || !me.mfa_verified) return <Login />;
  const perms = new Set(me.permissions);
  const external = !perms.has('*') && [...perms].every((p) => ['portal.customer', 'bpo.client', 'academy.learn'].includes(p));
  if (external) return <Suspense fallback={null}>{perms.has('portal.customer') ? <CustomerPortal /> : perms.has('bpo.client') ? <BpoClientPortal /> : <StudentPortal />}</Suspense>;
  return <Shell />;
}

window.addEventListener('unhandledrejection', (e) => { if (e.reason instanceof ApiError) e.preventDefault(); });
// After a deploy, an open tab may request code chunks that no longer exist. Reload once to pick up the new build
// (guarded so a genuinely broken deploy cannot cause a reload loop).
window.addEventListener('vite:preloadError', (e) => {
  try {
    const last = Number(sessionStorage.getItem('aeth:chunk-reload') ?? 0);
    if (Date.now() - last < 30_000) return;
    sessionStorage.setItem('aeth:chunk-reload', String(Date.now()));
  } catch { /* storage unavailable: still reload once */ }
  e.preventDefault();
  window.location.reload();
});

createRoot(document.getElementById('root')!).render(<StrictMode><BrowserRouter><AppProvider><Root /></AppProvider></BrowserRouter></StrictMode>);
