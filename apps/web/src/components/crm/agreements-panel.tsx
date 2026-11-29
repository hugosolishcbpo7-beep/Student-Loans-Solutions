import { useState, type FormEvent } from 'react';
import { FileText, Plus, Send, Ban, Trash2, CheckCircle2, X } from 'lucide-react';
import { usePocketbaseRecords } from '@/hooks/use-pocketbase-records';
import { useAuth } from '@/hooks/use-auth';
import pb from '@/lib/pocketbase-client';

type Template = { label: string; title: string; body: string };

const TEMPLATES: Template[] = [
	{ label: 'Blank document', title: '', body: '' },
	{
		label: 'Engagement agreement',
		title: 'Engagement agreement',
		body: [
			'This Engagement Agreement ("Agreement") is entered into between Student Loans Solutions ("we") and the borrower named below ("you").',
			'',
			'1. Services. We provide independent educational guidance and inquiry support regarding student loan repayment and forgiveness programs. We are not a government agency, loan servicer, or legal advisor.',
			'',
			'2. No guarantee. We do not guarantee any outcome, including loan forgiveness, approval, enrollment, or savings. Only the relevant program administrator can determine eligibility.',
			'',
			'3. No cost. Submitting an inquiry and this agreement create no fee and no obligation. You will never be asked to pay an upfront fee for a promise of forgiveness.',
			'',
			'4. Your responsibilities. You agree to provide accurate information and to verify all program details with Federal Student Aid or your loan servicer. Do not share your FSA ID, Social Security number, or account passwords.',
			'',
			'5. Consent. By signing, you consent to be contacted about your inquiry and acknowledge that you have read and agree to these terms.',
			'',
			'Please type your full legal name below to sign electronically.',
		].join('\n'),
	},
	{
		label: 'Information release authorization',
		title: 'Information release authorization',
		body: [
			'I, the borrower named below, authorize Student Loans Solutions to contact me regarding my student loan inquiry and to provide general educational guidance.',
			'',
			'I understand that Student Loans Solutions is not affiliated with the U.S. Department of Education or any loan servicer, and that I can access federal program information and apply for free through StudentAid.gov.',
			'',
			'I will not share sensitive identifiers such as my FSA ID, Social Security number, or account passwords.',
			'',
			'By typing my full legal name below, I provide my electronic signature and consent to this authorization.',
		].join('\n'),
	},
];

const formatDate = (value: string | null | undefined) =>
	value
		? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(value))
		: '—';

export function AgreementsPanel({ leadId, leadName }: { leadId: string; leadName: string }) {
	const { user } = useAuth();
	const agreements = usePocketbaseRecords('agreements', {
		filter: pb.filter('lead = {:leadId}', { leadId }),
		sort: '-created',
		realtime: true,
	});
	const [creating, setCreating] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [copied, setCopied] = useState<string | null>(null);

	async function createAgreement(formEl: HTMLFormElement, send: boolean) {
		const values = new FormData(formEl);
		const title = String(values.get('title') ?? '').trim();
		const body = String(values.get('body') ?? '').trim();
		if (!title || !body) {
			setError('A title and document content are required.');
			return;
		}
		setBusy(true);
		setError('');
		try {
			const token = crypto.randomUUID().replaceAll('-', '');
			const now = new Date().toISOString();
			await agreements.create({
				title,
				body,
				lead: leadId,
				status: send ? 'sent' : 'draft',
				token,
				created_by: user?.id ?? '',
				sent_at: send ? now : '',
			});
			setCreating(false);
		} catch {
			setError('Could not save the document. Please try again.');
		} finally {
			setBusy(false);
		}
	}

	async function sendForSignature(id: string) {
		setBusy(true);
		setError('');
		try {
			await agreements.update(id, { status: 'sent', sent_at: new Date().toISOString() });
		} catch {
			setError('Could not send the document.');
		} finally {
			setBusy(false);
		}
	}

	async function voidAgreement(id: string) {
		if (!window.confirm('Void this document? The signing link will stop working immediately.')) return;
		setBusy(true);
		setError('');
		try {
			await agreements.update(id, { status: 'voided' });
		} catch {
			setError('Could not void the document.');
		} finally {
			setBusy(false);
		}
	}

	async function deleteAgreement(id: string) {
		if (!window.confirm('Delete this document? This cannot be undone.')) return;
		setBusy(true);
		setError('');
		try {
			await agreements.remove(id);
		} catch {
			setError('Could not delete the document.');
		} finally {
			setBusy(false);
		}
	}

	async function copyLink(token: string) {
		const url = `${window.location.origin}/sign/${token}`;
		try {
			await navigator.clipboard.writeText(url);
			setCopied(token);
			setTimeout(() => setCopied(null), 2500);
		} catch {
			setError(`Could not copy automatically. Copy this link: ${url}`);
		}
	}

	function applyTemplate(form: HTMLFormElement, index: number) {
		const template = TEMPLATES[index];
		if (!template) return;
		const titleEl = form.elements.namedItem('title') as HTMLInputElement | null;
		const bodyEl = form.elements.namedItem('body') as HTMLTextAreaElement | null;
		if (titleEl) titleEl.value = template.title;
		if (bodyEl) bodyEl.value = template.body;
	}

	return (
		<div className="agreements-panel">
			<div className="agreements-head">
				<div>
					<p className="eyebrow">AGREEMENTS & E-SIGNATURE</p>
					<h3>Documents for {leadName}</h3>
				</div>
				{!creating && (
					<button className="button small" onClick={() => { setCreating(true); setError(''); }}>
						<Plus size={16} />Prepare document
					</button>
				)}
			</div>

			{error && <p className="field-error" role="alert">{error}</p>}

			{creating && (
				<form
					className="agreement-create"
					onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void createAgreement(event.currentTarget, false); }}
				>
					<div className="agreement-create-top">
						<label>Document title
							<input name="title" required maxLength={200} placeholder="e.g. Engagement agreement" />
						</label>
						<label>Start from a template
							<select
								name="template"
								defaultValue="0"
								onChange={(event) => applyTemplate(event.currentTarget.form as HTMLFormElement, Number(event.target.value))}
							>
								{TEMPLATES.map((template, index) => (
									<option key={index} value={index}>{template.label}</option>
								))}
							</select>
						</label>
					</div>
					<label>Document content
						<textarea name="body" rows={10} required maxLength={50000} placeholder="Write the agreement the borrower will review and sign…" />
					</label>
					<div className="agreement-create-actions">
						<button type="button" className="text-button" onClick={() => setCreating(false)}>
							<X size={15} />Cancel
						</button>
						<div className="agreement-create-send">
							<button type="submit" className="button small light" disabled={busy}>
								<FileText size={15} />{busy ? 'Saving…' : 'Save draft'}
							</button>
							<button
								type="button"
								className="button small"
								disabled={busy}
								onClick={(event) => {
									const formEl = event.currentTarget.closest('form');
									if (formEl) void createAgreement(formEl, true);
								}}
							>
								<Send size={15} />Save &amp; send
							</button>
						</div>
					</div>
				</form>
			)}

			{agreements.isLoading ? (
				<p className="agreements-empty">Loading documents…</p>
			) : !agreements.records.length ? (
				<p className="agreements-empty">No documents prepared yet. Use “Prepare document” to draft an agreement and send it for signature.</p>
			) : (
				<ul className="agreement-list">
					{agreements.records.map((agreement) => {
						const status = String(agreement.status);
						return (
							<li key={agreement.id} className="agreement-row">
								<div className="agreement-row-main">
									<FileText size={18} />
									<div>
										<strong>{agreement.title}</strong>
										<span>
											Prepared {formatDate(agreement.created)}
											{status === 'signed' && agreement.signed_at ? ` · Signed ${formatDate(agreement.signed_at)}` : ''}
											{status === 'sent' && agreement.sent_at ? ` · Sent ${formatDate(agreement.sent_at)}` : ''}
										</span>
									</div>
								</div>
								<span className={`agreement-status status-${status}`}>{status}</span>
								<div className="agreement-row-actions">
									{status === 'draft' && (
										<button className="text-button" onClick={() => sendForSignature(agreement.id)} disabled={busy}>
											<Send size={15} />Send
										</button>
									)}
									{status === 'sent' && (
										<button className="text-button" onClick={() => copyLink(String(agreement.token))}>
											{copied === agreement.token ? 'Copied!' : 'Copy link'}
										</button>
									)}
									{status === 'sent' && (
										<button className="text-button" onClick={() => voidAgreement(agreement.id)} disabled={busy}>
											<Ban size={15} />Void
										</button>
									)}
									{status === 'signed' && (
										<span className="agreement-signed">
											<CheckCircle2 size={15} /> {agreement.signer_name || 'Signed'}
										</span>
									)}
									{(status === 'draft' || status === 'sent') && (
										<button className="text-button" onClick={() => deleteAgreement(agreement.id)} disabled={busy}>
											<Trash2 size={15} />Delete
										</button>
									)}
								</div>
							</li>
						);
					})}
				</ul>
			)}

			<p className="agreements-footnote">
				Each signed document captures the signer’s typed name, consent, timestamp, and IP address as an audit trail.
				Signing links are private to each borrower and stop working once a document is signed or voided.
			</p>
		</div>
	);
}
