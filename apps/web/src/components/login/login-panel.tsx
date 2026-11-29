import { useState, type FormEvent } from 'react';
import { useNavigate, Link } from 'react-router';
import { LockKeyhole, ArrowUpRight } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { pocketbaseClient } from '@/lib/pocketbase-client';

const RESET_CONFIRMATION =
 'If an account exists for that email address, password-reset instructions will be sent.';

export function LoginPanel() {
 const { login } = useAuth();
 const navigate = useNavigate();
 const [reset, setReset] = useState(false);
 const [busy, setBusy] = useState(false);
 const [message, setMessage] = useState('');
 const [error, setError] = useState('');

 async function requestReset(email: string) {
  const res = await fetch('/api/request-password-reset', {
   method: 'POST',
   headers: { 'Content-Type': 'application/json' },
   body: JSON.stringify({ email }),
  });

  if (res.status === 422) {
   setError('Please enter a valid email address.');
   return;
  }
  if (res.status === 429) {
   setError('Too many reset requests. Please try again later.');
   return;
  }
  if (!res.ok) {
   setError('We couldn’t process the request. Please try again in a few minutes.');
   return;
  }

  // Do not render server-supplied messages or account-specific response data.
  setMessage(RESET_CONFIRMATION);
 }

 async function submit(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  setBusy(true);
  setError('');
  setMessage('');
  try {
   if (reset) {
    await requestReset(String(data.get('email')));
   } else {
    const result = await login(String(data.get('email')), String(data.get('password')));
    if (result.record.role !== 'admin') {
     pocketbaseClient.authStore.clear();
     setError('This workspace is available to authorized advisors only.');
    } else {
     navigate('/crm');
    }
   }
  } catch {
   setError(reset
    ? 'We couldn’t process the request. Please try again in a few minutes.'
    : 'Unable to sign in. Check your email and password and try again.');
  } finally {
   setBusy(false);
  }
 }

 return <main className="login-page"><div className="login-panel"><span className="login-icon"><LockKeyhole size={24}/></span><p className="eyebrow">STUDENT LOANS SOLUTIONS / ADVISOR WORKSPACE</p><h1>{reset ? 'A fresh start.' : 'Welcome back.'}</h1><p>{reset ? 'Enter your account email to request a secure password reset link.' : 'Sign in to manage inquiries and help people find their next step.'}</p><form onSubmit={submit}><label>Email address<input type="email" name="email" autoComplete="email" placeholder="Your work email" required/></label>{!reset && <label>Password<input type="password" name="password" autoComplete="current-password" required placeholder="Your password"/></label>}{error && <p className="field-error" role="alert">{error}</p>}{message && <p className="success-message" role="status">{message}</p>}<button className="button submit-button" disabled={busy}>{busy ? 'Please wait…' : reset ? 'Send reset link' : 'Sign in to workspace'}<ArrowUpRight size={17}/></button></form><button className="text-button" onClick={()=>{setReset(!reset);setError('');setMessage('');}}>{reset ? 'Back to sign in' : 'Forgot password?'}</button><div className="login-note">Private workspace. Access is by invitation only.<br/>Contact your site owner if you need an account.</div><Link className="back-link" to="/">← Back to Student Loans Solutions</Link></div></main>;
}
