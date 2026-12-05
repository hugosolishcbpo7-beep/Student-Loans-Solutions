/**
 * Website inquiries → Aetherion BOSS public intake (first-party; replaces the PocketBase 'leads' collection).
 * The intake key and Aetherion address are server-side environment values; they never reach the browser.
 */
import { withApi, apiError, json, readFormData } from '@/lib/api.server';

const allowedLoanTypes = ['Federal', 'Private', 'Both', 'Not sure'];
const allowedBalances = ['Under $10,000', '$10,000–$25,000', '$25,000–$50,000', '$50,000–$100,000', 'Over $100,000', 'Not sure'];
const allowedEmployment = ['Government or nonprofit', 'Education', 'Healthcare', 'Private sector', 'Other'];

export const action = withApi(async ({ request }) => {
	if (request.method !== 'POST') return apiError(405, 'Method not allowed.');
	let form: FormData;
	try { form = await readFormData(request); } catch { return apiError(400, 'Invalid inquiry.'); }
	const name = String(form.get('name') || '').trim();
	const email = String(form.get('email') || '').trim().toLowerCase();
	const phone = String(form.get('phone') || '').trim();
	const loanType = String(form.get('loan_type') || '');
	const balance = String(form.get('balance') || '');
	const employment = String(form.get('employment') || '');
	const message = String(form.get('message') || '').trim();
	const consent = form.get('consent') === 'on' || form.get('consent') === 'true';
	if (!name || name.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
		phone.length > 40 || message.length > 3000 || !consent) {
		return apiError(422, 'Please check the required fields and consent.');
	}
	if (!allowedLoanTypes.includes(loanType) || (balance && !allowedBalances.includes(balance)) ||
		(employment && !allowedEmployment.includes(employment))) return apiError(422, 'Please check the selected options.');

	const base = (process.env.AETHERION_URL ?? '').replace(/\/+$/, '');
	const key = process.env.AETHERION_INTAKE_KEY ?? '';
	if (!/^https?:\/\//.test(base) || !key.startsWith('aik_')) return apiError(503, 'Inquiry submission is temporarily unavailable.');
	try {
		const r = await fetch(`${base}/api/public/intake/inquiries`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
			body: JSON.stringify({ name, email, phone, loan_type: loanType, ...(balance ? { balance } : {}), ...(employment ? { employment } : {}), message, consent: true, source_page: '/' }),
			signal: AbortSignal.timeout(10_000),
		});
		if (!r.ok) return apiError(r.status === 429 ? 429 : 503, r.status === 429 ? 'Too many submissions. Please try again shortly.' : 'Inquiry submission is temporarily unavailable.');
		return json({ ok: true }, { status: 201 });
	} catch {
		return apiError(503, 'Inquiry submission is temporarily unavailable.');
	}
});
