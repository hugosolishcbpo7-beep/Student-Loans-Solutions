import { withApi, apiError, json, readFormData } from '@/lib/api.server';
import { pocketbasePublic } from '@/lib/pocketbase-public.server';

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
  const allowedLoanTypes = ['Federal', 'Private', 'Both', 'Not sure'];
  const allowedBalances = ['Under $10,000', '$10,000–$25,000', '$25,000–$50,000', '$50,000–$100,000', 'Over $100,000', 'Not sure'];
  const allowedEmployment = ['Government or nonprofit', 'Education', 'Healthcare', 'Private sector', 'Other'];
  if (!allowedLoanTypes.includes(loanType) || (balance && !allowedBalances.includes(balance)) ||
      (employment && !allowedEmployment.includes(employment))) return apiError(422, 'Please check the selected options.');
  try {
    const record = await pocketbasePublic(request).createRecord<{ id: string }>('leads', {
      name, email, phone, loan_type: loanType, balance, employment, message,
      consent: true, status: 'New', notes: '', follow_up: '',
    });
    return json({ ok: true, id: record.id }, { status: 201 });
  } catch {
    return apiError(503, 'Inquiry submission is temporarily unavailable.');
  }
});
