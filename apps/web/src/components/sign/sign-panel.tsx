import { useState, type FormEvent } from 'react';
import { Link, Form, useNavigation } from 'react-router';
import { ShieldCheck, FileSignature, CheckCircle2, AlertCircle, LockKeyhole, Clock } from 'lucide-react';
import type { AgreementView } from '@/routes/sign';

type ActionData = { error?: string; ok?: boolean };

const formatDate = (value: string | null) =>
	value
		? new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(value))
		: '—';

const formatDateTime = (value: string | null) =>
	value
		? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(value)) + ' UTC'
		: '—';

export function SignPanel({ agreement, actionData }: { agreement: AgreementView; actionData?: ActionData }) {
	const navigation = useNavigation();
	const busy = navigation.state === 'submitting';
	const [error, setError] = useState(actionData?.error ?? '');

	if (!agreement) {
		return (
			<main className="sign-page">
				<div className="sign-card">
					<span className="login-icon"><AlertCircle size={24} /></span>
					<h1>This link isn’t valid</h1>
					<p className="sign-success">This signing link is invalid, has expired, or the document has been removed. If you believe this is an error, please contact Student Loans Solutions.</p>
					<Link className="back-link" to="/">← Back to Student Loans Solutions</Link>
				</div>
			</main>
		);
	}

	if (actionData?.ok || agreement.status === 'signed') {
		return (
			<main className="sign-page">
				<div className="sign-card">
					<span className="login-icon signed"><CheckCircle2 size={24} /></span>
					<p className="eyebrow">DOCUMENT SIGNED</p>
					<h1>{agreement.title}</h1>
					<p className="sign-success">Thank you, {agreement.signerName || agreement.leadName || 'borrower'}. Your electronic signature was recorded on <strong>{formatDateTime(agreement.signedAt)}</strong>.</p>
					<dl className="sign-audit">
						<div><dt>Signed by</dt><dd>{agreement.signerName || '—'}</dd></div>
						<div><dt>Signed at</dt><dd>{formatDateTime(agreement.signedAt)}</dd></div>
						<div><dt>Document ID</dt><dd>{agreement.id}</dd></div>
					</dl>
					<p className="sign-note">A copy of this signed record is retained securely by Student Loans Solutions. We are an independent educational service — not a government agency, loan servicer, or legal advisor — and forgiveness is not guaranteed.</p>
					<Link className="back-link" to="/">← Back to Student Loans Solutions</Link>
				</div>
			</main>
		);
	}

	if (agreement.status === 'voided') {
		return (
			<main className="sign-page">
				<div className="sign-card">
					<span className="login-icon"><AlertCircle size={24} /></span>
					<h1>This document is no longer available</h1>
					<p className="sign-success">This document has been voided and can no longer be signed. Contact Student Loans Solutions if you need a new copy.</p>
					<Link className="back-link" to="/">← Back to Student Loans Solutions</Link>
				</div>
			</main>
		);
	}

	if (agreement.status === 'draft') {
		return (
			<main className="sign-page">
				<div className="sign-card">
					<span className="login-icon"><Clock size={24} /></span>
					<h1>Not ready to sign yet</h1>
					<p className="sign-success">This document is still being prepared. Please wait for your advisor to send the final version for your signature.</p>
					<Link className="back-link" to="/">← Back to Student Loans Solutions</Link>
				</div>
			</main>
		);
	}

	function onSubmit(event: FormEvent<HTMLFormElement>) {
		const form = event.currentTarget;
		const nameInput = form.elements.namedItem('signer_name') as HTMLInputElement | null;
		const consentInput = form.elements.namedItem('consent') as HTMLInputElement | null;
		const nameVal = (nameInput?.value ?? '').trim();
		const consentVal = Boolean(consentInput?.checked);

		if (!nameVal) {
			event.preventDefault();
			setError('Please type your full legal name to sign.');
			return;
		}
		if (!consentVal) {
			event.preventDefault();
			setError('You must confirm your consent to sign electronically.');
			return;
		}
		setError('');
	}

	return (
		<main className="sign-page">
			<div className="sign-card">
				<div className="sign-doc-head">
					<span className="login-icon"><FileSignature size={22} /></span>
					<div>
						<p className="eyebrow">STUDENT LOANS SOLUTIONS / E-SIGNATURE</p>
						<h1>{agreement.title}</h1>
					</div>
				</div>
				<dl className="sign-parties">
					<div><dt>From</dt><dd>Student Loans Solutions</dd></div>
					<div><dt>To</dt><dd>{agreement.leadName || 'Borrower'}{agreement.leadEmail ? ` · ${agreement.leadEmail}` : ''}</dd></div>
					<div><dt>Sent</dt><dd>{formatDate(agreement.sentAt)}</dd></div>
				</dl>
				<div className="sign-body">{agreement.body}</div>
				<Form className="sign-form" method="post" onSubmit={onSubmit}>
					<p className="sign-instruct">To sign, type your full legal name below and confirm your consent. Your typed name and the timestamp become your binding electronic signature.</p>
					<label>Full legal name
						<input name="signer_name" maxLength={120} placeholder="Type your full legal name" autoComplete="name" required />
					</label>
					<label className="consent-label">
						<input type="checkbox" name="consent" />
						<span>I have read the document above and consent to sign it electronically. I understand my typed name constitutes my legal signature, that this signature is binding, and that Student Loans Solutions is an independent service — not a government agency, loan servicer, or legal advisor — and that forgiveness is not guaranteed.</span>
					</label>
					{error && <p className="field-error" role="alert">{error}</p>}
					<button className="button submit-button" type="submit" disabled={busy}>
						<LockKeyhole size={16} />{busy ? 'Signing…' : 'Sign document'}
					</button>
				</Form>
				<div className="sign-trust">
					<ShieldCheck size={15} />
					<span>Your signature is captured securely with a timestamp and audit record. We never ask for your FSA ID, Social Security number, or account passwords.</span>
				</div>
				<Link className="back-link" to="/">← Back to Student Loans Solutions</Link>
			</div>
		</main>
	);
}
