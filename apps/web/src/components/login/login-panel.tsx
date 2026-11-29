import { useState, type FormEvent } from 'react';
import { useNavigate, Link } from 'react-router';
import { LockKeyhole, ArrowUpRight } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';

const RESET_CONFIRMATION =
  'If an account exists for that email address, password-reset instructions will be sent.';

type Step = 'credentials' | 'pin' | 'totp';

export function LoginPanel() {
  const { login, verifyPin, verifyTotp } = useAuth();
  const navigate = useNavigate();
  const [reset, setReset] = useState(false);
  const [step, setStep] = useState<Step>('credentials');
  const [channel, setChannel] = useState<'email' | 'sms'>('email');
  const [challengeId, setChallengeId] = useState('');
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function requestReset(address: string) {
    const res = await fetch('/api/request-password-reset', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: address }),
    });
    if (res.status === 422) throw new Error('Please enter a valid email address.');
    if (res.status === 429) throw new Error('Too many reset requests. Please try again later.');
    if (!res.ok) throw new Error('We couldn’t process the request. Please try again in a few minutes.');
    setMessage(RESET_CONFIRMATION);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true); setError(''); setMessage('');
    try {
      if (reset) {
        await requestReset(String(data.get('email')));
      } else if (step === 'credentials') {
        const address = String(data.get('email') || email);
        const result = await login(address, String(data.get('password') || ''), channel);
        if (!result.challengeId) throw new Error('Unable to start verification. Please try again.');
        setEmail(address); setChallengeId(result.challengeId); setStep('pin');
        setMessage(`A verification code was requested by ${channel === 'email' ? 'email' : 'SMS'}.`);
      } else if (step === 'pin') {
        const result = await verifyPin(challengeId, String(data.get('pin') || ''));
        if (result.totpRequired) setStep('totp');
        else navigate('/crm');
      } else {
        const result = recoveryMode
          ? await verifyTotp(challengeId, undefined, String(data.get('recoveryCode') || ''))
          : await verifyTotp(challengeId, String(data.get('totpCode') || ''));
        if (result.user) navigate('/crm');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to complete sign-in. Please try again.');
    } finally { setBusy(false); }
  }

  const title = reset ? 'A fresh start.' : step === 'credentials' ? 'Welcome back.' : step === 'pin' ? 'Verify your account.' : 'Authenticator verification.';
  const description = reset
    ? 'Enter your account email to request a secure password reset link.'
    : step === 'credentials'
      ? 'Sign in to manage inquiries and help people find their next step.'
      : step === 'pin'
        ? `Enter the six-digit code sent by ${channel === 'email' ? 'email' : 'SMS'}.`
        : 'Enter the current code from your authenticator app.';

  return <main className="login-page"><div className="login-panel">
    <span className="login-icon"><LockKeyhole size={24}/></span>
    <p className="eyebrow">STUDENT LOANS SOLUTIONS / ADVISOR WORKSPACE</p>
    <h1>{title}</h1><p>{description}</p>
    <form onSubmit={submit}>
      {(reset || step === 'credentials') && <label>Email address<input type="email" name="email" autoComplete="email" placeholder="Your work email" required value={email} onChange={event => setEmail(event.target.value)}/></label>}
      {!reset && step === 'credentials' && <>
        <label>Password<input type="password" name="password" autoComplete="current-password" required placeholder="Your password"/></label>
        <label>Verification method<select value={channel} onChange={event => setChannel(event.target.value as 'email' | 'sms')}><option value="email">Email verification</option><option value="sms">SMS verification (verified phone only)</option></select></label>
      </>}
      {!reset && step === 'pin' && <label>Six-digit verification code<input name="pin" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} required/></label>}
      {!reset && step === 'totp' && (recoveryMode
        ? <label>Recovery code<input name="recoveryCode" autoComplete="off" required/></label>
        : <label>Authenticator code<input name="totpCode" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} required/></label>)}
      {error && <p className="field-error" role="alert">{error}</p>}
      {message && <p className="success-message" role="status">{message}</p>}
      <button className="button submit-button" disabled={busy}>{busy ? 'Please wait…' : reset ? 'Send reset link' : step === 'credentials' ? 'Continue to verification' : 'Verify and sign in'}<ArrowUpRight size={17}/></button>
    </form>
    {step === 'totp' && !reset && <button type="button" className="text-button" onClick={() => setRecoveryMode(value => !value)}>{recoveryMode ? 'Use authenticator code' : 'Use a recovery code'}</button>}
    {step !== 'credentials' && <button type="button" className="text-button" onClick={() => { setStep('credentials'); setChallengeId(''); setMessage(''); setError(''); setRecoveryMode(false); }}>Start over</button>}
    {step === 'credentials' && <button type="button" className="text-button" onClick={() => { setReset(!reset); setError(''); setMessage(''); }}>{reset ? 'Back to sign in' : 'Forgot password?'}</button>}
    <div className="login-note">Private workspace. Access is by invitation only.<br/>Contact your site owner if you need an account.</div>
    <Link className="back-link" to="/">← Back to Student Loans Solutions</Link>
  </div></main>;
}
