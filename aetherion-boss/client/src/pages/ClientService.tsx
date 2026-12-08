/** Client file tabs for the Student Loans Solutions workflow: payment cards (debit/credit), client email, the information
 *  the service agreement needs, and generating + sending the agreement from the CRM. The server validates everything. */
import { Fragment, useEffect, useState } from 'react';
import { api, ApiError, when } from '../api';
import SignatureManager, { type Adopted } from '../components/SignatureManager';
import { CustomTab } from '../components/ClientTabs';
import { useApp } from '../state';
import { Badge, Empty, ErrorNote, Field, useLoad } from '../components/ui';
import { useLayout, CustomFieldsForm, changedCustom } from '../components/CustomFields';
import { AgreementInfoEditor, builtinView } from '../components/AgreementInfoEditor';
import { useGrid } from '../components/GridSettings';

type Run = (fn: () => Promise<unknown>, ok?: string) => Promise<void>;
export const US_STATES = ['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'PR', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY'];
const BRAND: Record<string, string> = { visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', discover: 'Discover', other: 'Card' };
const luhn = (n: string) => /^\d{13,19}$/.test(n) && [...n].reverse().reduce((s, ch, i) => { let d = Number(ch); if (i % 2) { d *= 2; if (d > 9) d -= 9; } return s + d; }, 0) % 10 === 0;
const brandOf = (n: string) => (/^4/.test(n) ? 'visa' : /^(5[1-5]|2[2-7])/.test(n) ? 'mastercard' : /^3[47]/.test(n) ? 'amex' : /^(6011|65|64[4-9]|622)/.test(n) ? 'discover' : n ? 'other' : '');
const toMinor = (s: string) => { const n = Number(String(s ?? '').replace(/[$,\s]/g, '')); return String(s ?? '').trim() === '' ? null : Number.isFinite(n) ? Math.round(n * 100) : NaN; };
const dollars = (m: any) => (m === null || m === undefined || m === '' ? '' : (Number(m) / 100).toFixed(2));
const fieldErrs = (e: any): Record<string, string> => {
  const d = e?.details;
  if (Array.isArray(d)) return Object.fromEntries(d.map((i: any) => [String(i.path?.[0] ?? '_'), i.message]));
  return d && typeof d === 'object' ? d : { _: e?.message ?? 'Save failed' };
};

// ───────────── Credit Cards (payment method) ─────────────
export function PaymentCards({ leadId, client, run, onError }: { leadId: string; client: any; run: Run; onError: (e: unknown) => void }) {
  const { can } = useApp(); const list = useLoad(() => api(`/crm/clients/${leadId}/payment-cards`), [leadId]);
  const leadLayout = useLayout('leads'); const rec = useLoad(() => api<any>(`/crm/clients/${leadId}/file`).then((x) => x.client), [leadId]);
  const [f, setF] = useState<any>(null); const [shown, setShown] = useState<Record<string, string>>({}); const [shownCvv, setShownCvv] = useState<Record<string, string>>({}); const [errs, setErrs] = useState<Record<string, string>>({});
  const blank = () => ({ funding: '', issuer: '', name_on_card: `${client.first_name ?? ''} ${client.last_name ?? ''}`.trim(), card_number: '', exp_month: '', exp_year: '', cvv: '',
    billing_line1: client.address_line1 ?? '', billing_line2: client.address_line2 ?? '', billing_city: client.city ?? '', billing_state: client.state ?? '', billing_postal_code: client.postal_code ?? '', is_primary: !(list.data as any[] | null)?.some((c: any) => !c.removed_at) });   // the first card is the agreement card
  const digits = (f?.card_number ?? '').replace(/\D/g, ''); const detected = digits ? brandOf(digits) : (f?.brand ?? '');
  const editing: string | null = f?.editing ?? null;   // editing a saved card: a blank number keeps the stored one
  const numberBad = digits.length >= 13 && !luhn(digits);
  const years = Array.from({ length: 15 }, (_, i) => new Date().getFullYear() + i);
  const reveal = async (id: string) => {
    const reason = window.prompt('Reason for viewing the full card number (recorded in the audit log):'); if (!reason) return;
    try { const r = await api(`/crm/payment-cards/${id}/reveal`, { body: { reason } }); setShown({ ...shown, [id]: r.card_number.replace(/(\d{4})(?=\d)/g, '$1 ') }); } catch (e) { onError(e); }
  };
  const revealCvv = async (id: string) => {
    const reason = window.prompt('Reason for viewing the CVV (recorded in the audit log):'); if (!reason) return;
    try { const r = await api(`/crm/payment-cards/${id}/reveal-cvv`, { body: { reason } }); setShownCvv({ ...shownCvv, [id]: r.cvv }); } catch (e) { onError(e); }
  };
  const enterCvv = (c: any) => {
    const v = window.prompt(`CVV for ${BRAND[c.brand]} ••••${c.last4} (${c.brand === 'amex' ? '4' : '3'} digits):`); if (!v) return;
    run(async () => { await api(`/crm/payment-cards/${c.id}/cvv`, { method: 'PUT', body: { cvv: v.trim() } }); setShownCvv({ ...shownCvv, [c.id]: '' }); list.reload(); }, 'CVV saved');
  };
  const firstCharge = (c: any) => {
    if (!window.confirm(`Mark the first charge on ${BRAND[c.brand]} ••••${c.last4} as approved?${c.cvv_on_file ? '\n\nThe CVV is then erased: recurring charges run on the card on file without it (card-network rule).' : ''}`)) return;
    run(async () => { await api(`/crm/payment-cards/${c.id}/first-charge-approved`, { body: {} }); setShownCvv({ ...shownCvv, [c.id]: '' }); list.reload(); }, 'First charge recorded');
  };
  const cvvLen = detected === 'amex' ? 4 : 3;
  const cvvBad = !!f?.cvv && (f.cvv.length !== cvvLen || /\D/.test(f.cvv));
  const save = () => run(async () => {
    setErrs({});
    try {
      if (editing) {
        await api(`/crm/payment-cards/${editing}`, { method: 'PUT', body: { funding: f.funding, issuer: f.issuer || null, name_on_card: f.name_on_card.trim(), ...(digits ? { card_number: digits } : {}),
          exp_month: Number(f.exp_month), exp_year: Number(f.exp_year), billing_line1: f.billing_line1.trim(), billing_line2: f.billing_line2.trim() || null,
          billing_city: f.billing_city.trim(), billing_state: f.billing_state, billing_postal_code: f.billing_postal_code.trim(), ...(f.cvv ? { cvv: f.cvv } : {}) } });
        setF(null); list.reload(); return;
      }
      await api(`/crm/clients/${leadId}/payment-cards`, { body: { funding: f.funding, issuer: f.issuer || null, name_on_card: f.name_on_card.trim(), card_number: digits,
        exp_month: Number(f.exp_month), exp_year: Number(f.exp_year), billing_line1: f.billing_line1.trim(), billing_line2: f.billing_line2.trim() || null,
        billing_city: f.billing_city.trim(), billing_state: f.billing_state, billing_postal_code: f.billing_postal_code.trim(), is_primary: f.is_primary, ...(f.cvv ? { cvv: f.cvv } : {}) } });
      setF(null); list.reload();
    } catch (e) { setErrs(fieldErrs(e)); throw e; }
  }, 'Card saved');
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  // what still blocks saving, in plain words (shown next to Save card, so the button is never grey without a reason)
  const now = new Date(); const expired = f?.exp_year && f?.exp_month && (Number(f.exp_year) < now.getFullYear() || (Number(f.exp_year) === now.getFullYear() && Number(f.exp_month) < now.getMonth() + 1));
  const missing: string[] = !f ? [] : [
    ...(!f.funding ? ['choose Debit or Credit'] : []),
    ...(f.name_on_card.trim().length < 2 ? ['the name on the card'] : []),
    ...(editing && !digits ? [] : digits.length < 13 ? ['the full card number (13–19 digits)'] : !luhn(digits) ? ['a valid card number — the digits entered are not a real card number (one digit is probably mistyped)'] : []),
    ...(!f.exp_month || !f.exp_year ? ['the expiration month and year'] : expired ? ['an expiration date that has not passed'] : []),
    ...(cvvBad ? [`a ${cvvLen}-digit CVV`] : []),
    ...(!f.billing_line1.trim() ? ['the billing address'] : []), ...(!f.billing_city.trim() ? ['the billing city'] : []), ...(!f.billing_state ? ['the billing state'] : []),
    ...(!/^\d{5}(-\d{4})?$/.test(f.billing_postal_code.trim()) ? ['a 5-digit billing ZIP'] : []),
  ];
  const ready = !!f && missing.length === 0;
  return <div className="slf-pane">
    <p className="slf-hint">The payment method the client authorizes for Student Loans Solutions' fees. It fills the Credit Card Authorization page of the service agreement. The card number is encrypted; it is shown masked, and every full view is audited. The CVV is encrypted and kept only until the first charge is approved, then erased automatically — recurring charges run on the card on file without it (card-network rule). It never appears on the agreement.</p>
    {can('crm.write') && !f && <div className="row"><button className="btn sm btn-gold" onClick={() => { setF(blank()); setErrs({}); }}>Add card</button></div>}
    {f && <div className="note cc-form">
      <h4>{editing ? `Edit card ${BRAND[f.brand] ?? ''} ••••${f.last4}` : 'Credit / Debit Card Account'}</h4>
      <div className="cc-cols">
        <fieldset className="custom-section"><legend>Card Info</legend><div className="stack">
          <Field label="Debit / Credit *"><select aria-label="Debit or credit" value={f.funding} onChange={set('funding')}><option value="">— select —</option><option value="debit">Debit</option><option value="credit">Credit</option></select></Field>
          <Field label="Card type" hint="Detected from the card number."><input aria-label="Card type" value={detected ? BRAND[detected] : ''} readOnly placeholder="Enter the card number" /></Field>
          <Field label="Card issuer"><input aria-label="Card issuer" value={f.issuer} onChange={set('issuer')} placeholder="e.g. Chase" /></Field>
          <Field label="Name on card *"><input aria-label="Name on card" value={f.name_on_card} onChange={set('name_on_card')} /></Field>
          <Field label={editing ? 'Card number' : 'Card number *'} hint={numberBad ? 'This card number fails the checksum — check the digits.' : errs.card_number ?? (editing && !digits ? `Leave blank to keep ••••${f.last4}; type a new number to replace the card` : `${digits.length} digits`)}>
            <input aria-label="Card number" inputMode="numeric" autoComplete="off" maxLength={23} value={f.card_number} onChange={(e) => setF({ ...f, card_number: e.target.value.replace(/[^\d ]/g, '') })} /></Field>
          {numberBad && <div className="error-note" role="alert"><strong>This is not a valid card number.</strong> Every real Visa, Mastercard, American Express and Discover number passes a check that this one fails — one digit is probably mistyped. Please re-check the number with the client. (For testing, use 4111 1111 1111 1111.)</div>}
          <Field label="Expiration date *"><span className="row">
            <select aria-label="Expiration month" value={f.exp_month} onChange={set('exp_month')}><option value="">Month</option>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{String(i + 1).padStart(2, '0')}</option>)}</select>
            <select aria-label="Expiration year" value={f.exp_year} onChange={set('exp_year')}><option value="">Year</option>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select></span></Field>
          <Field label="CVV" hint={cvvBad ? `The CVV is ${cvvLen} digits${detected === 'amex' ? ' on American Express (front of the card)' : ' (back of the card)'}.` : errs.cvv ?? 'Encrypted; erased once the first charge is approved.'}>
            <input className="cvv-input" aria-label="CVV" inputMode="numeric" autoComplete="off" maxLength={4} value={f.cvv} onChange={(e) => setF({ ...f, cvv: e.target.value.replace(/\D/g, '') })} /></Field>
        </div></fieldset>
        <fieldset className="custom-section"><legend>Billing Info</legend><div className="stack">
          <Field label="Address *"><input aria-label="Billing address" value={f.billing_line1} onChange={set('billing_line1')} /></Field>
          <Field label="Address 2"><input aria-label="Billing address 2" value={f.billing_line2} onChange={set('billing_line2')} /></Field>
          <Field label="City *"><input aria-label="Billing city" value={f.billing_city} onChange={set('billing_city')} /></Field>
          <Field label="State *"><select aria-label="Billing state" value={f.billing_state} onChange={set('billing_state')}><option value="">— select —</option>{US_STATES.map((s) => <option key={s}>{s}</option>)}</select></Field>
          <Field label="ZIP *"><input aria-label="Billing ZIP" inputMode="numeric" maxLength={10} value={f.billing_postal_code} onChange={set('billing_postal_code')} /></Field>
          {!editing && <label className="check"><input type="checkbox" checked={f.is_primary} onChange={set('is_primary')} /> Use this card for the agreement (primary)</label>}
        </div></fieldset>
      </div>
      {errs._ && <small className="err" role="alert">{errs._}</small>}
      <div className="row"><button className="btn btn-gold" disabled={!ready} onClick={save}>{editing ? 'Save changes' : 'Save card'}</button><button className="btn btn-ghost" onClick={() => setF(null)}>Cancel</button>
        {!ready && missing.length > 0 && <span className="bad-text small" role="status">To save this card, add or fix: {missing.join(' · ')}</span>}</div>
    </div>}
    {list.data?.length === 0 ? <Empty>No payment card on file.</Empty> : <table className="table"><thead><tr><th>Card</th><th>Name on card</th><th>Number</th><th>Expires</th><th>CVV</th><th>Billing address</th><th /></tr></thead>
      <tbody>{list.data?.map((c: any) => <tr key={c.id}><td><b>{BRAND[c.brand]} {c.funding}</b>{c.issuer && <><br /><small className="muted">{c.issuer}</small></>}{c.is_primary && <> <Badge tone="gold">primary</Badge></>}</td>
        <td>{c.name_on_card}</td>
        <td className="nowrap"><code>{shown[c.id] ?? `•••• •••• •••• ${c.last4}`}</code>{!shown[c.id] && can('crm.pii') && <button className="btn sm btn-ghost" onClick={() => reveal(c.id)}>Reveal</button>}</td>
        <td>{String(c.exp_month).padStart(2, '0')}/{String(c.exp_year).slice(-2)}</td>
        <td className="nowrap">{c.cvv_on_file ? <><code>{shownCvv[c.id] || '•••'}</code>{!shownCvv[c.id] && can('crm.pii') && <button className="btn sm btn-ghost" onClick={() => revealCvv(c.id)}>Reveal</button>}</>
          : c.first_charge_approved_at ? <small className="muted" title={`First charge approved ${when(c.first_charge_approved_at)}`}>erased after first charge</small>
          : can('crm.write') ? <button className="btn sm btn-ghost" onClick={() => enterCvv(c)}>Enter CVV</button> : <small className="muted">—</small>}</td>
        <td>{[c.billing_line1, c.billing_line2, c.billing_city, `${c.billing_state} ${c.billing_postal_code}`].filter(Boolean).join(', ')}</td>
        <td>{can('crm.write') && <span className="row">{!c.first_charge_approved_at && <button className="btn sm btn-ghost" title="Record that the first charge on this card was approved; the CVV is then erased" onClick={() => firstCharge(c)}>First charge approved</button>}
          {!c.is_primary && <button className="btn sm btn-ghost" onClick={() => run(async () => { await api(`/crm/payment-cards/${c.id}/primary`, { body: {} }); list.reload(); }, 'Primary card changed')}>Make primary</button>}
          <button className="btn sm" onClick={() => { setErrs({}); setF({ editing: c.id, brand: c.brand, last4: c.last4, funding: c.funding, issuer: c.issuer ?? '', name_on_card: c.name_on_card, card_number: '', cvv: '',
            exp_month: String(c.exp_month), exp_year: String(c.exp_year), billing_line1: c.billing_line1 ?? '', billing_line2: c.billing_line2 ?? '', billing_city: c.billing_city ?? '', billing_state: c.billing_state ?? '', billing_postal_code: c.billing_postal_code ?? '', is_primary: c.is_primary }); }}>Edit</button>
          <button className="btn sm btn-ghost" onClick={() => { if (window.confirm(`Remove ${BRAND[c.brand]} ••••${c.last4}? The stored number and CVV are erased.`)) run(async () => { await api(`/crm/payment-cards/${c.id}`, { method: 'DELETE' }); list.reload(); }, 'Card removed'); }}>Remove</button></span>}</td></tr>)}</tbody></table>}
    {/* your own fields on this tab (super admin adds, renames, deletes them; agents fill them in) */}
    {rec.data && (can('designer.publish') || leadLayout?.sections.some((s) => s.id === 'credit_cards' && s.fields.length)) && <CustomTab view="x-credit-cards" label="Credit Cards" layout={leadLayout} record={rec.data} canEdit={can('crm.write')} canDesign={can('designer.publish')}
      save={(custom) => api(`/crm/leads/${leadId}`, { method: 'PATCH', body: { custom } }).then(() => rec.reload())} onChanged={() => rec.reload()} />}
  </div>;
}

// ───────────── Emails ─────────────
const DELIVERY: Record<string, [string, any]> = { delivered: ['Delivered', 'ok'], queued_external: ['Sending…', 'gold'], failed: ['Failed', 'bad'], held_local: ['Held (email sending is off)', 'muted'] };
export function Emails({ leadId, client, run }: { leadId: string; client: any; run: Run }) {
  const { can } = useApp(); const list = useLoad(() => api(`/crm/clients/${leadId}/emails`), [leadId]);
  const [to, setTo] = useState(client.email ?? ''); const [subject, setSubject] = useState(''); const [body, setBody] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => setTo(client.email ?? ''), [client.email]);
  useEffect(() => { if (!list.data?.some((m: any) => m.delivery_status === 'queued_external')) return; const t = setTimeout(list.reload, 4000); return () => clearTimeout(t); }, [list.data]);
  const send = () => run(async () => { await api(`/crm/clients/${leadId}/emails`, { body: { to: to.trim() || undefined, subject: subject.trim(), body: body.trim() } }); setSubject(''); setBody(''); list.reload(); }, 'Email queued — the status updates when the mail server answers');
  return <div className="slf-pane">
    {can('crm.write') && <div className="note email-compose">
      <div className="form-grid">
        <Field label="To"><input aria-label="Email to" type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="client@example.com" /></Field>
        <Field label="Subject"><input aria-label="Email subject" value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} /></Field>
      </div>
      <Field label="Message"><textarea aria-label="Email message" rows={6} value={body} onChange={(e) => setBody(e.target.value)} placeholder={`Hello ${client.first_name ?? ''},`} /></Field>
      <div className="row"><button className="btn btn-gold" disabled={!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.trim()) || !subject.trim() || !body.trim()} onClick={send}>Send email</button>
        <small className="muted">Sent from your company mailbox. “Delivered” means the mail server accepted it.</small></div>
    </div>}
    {list.data?.length === 0 ? <Empty>No emails sent to this client yet.</Empty> : <table className="table"><thead><tr><th>Sent</th><th>To</th><th>Subject</th><th>Type</th><th>Status</th><th>By</th></tr></thead>
      <tbody>{list.data?.map((m: any) => <Fragment key={m.id}><tr className={m.body ? 'clickable' : ''} onClick={() => m.body && setOpen(open === m.id ? null : m.id)}>
        <td className="nowrap">{when(m.created_at)}</td><td>{m.recipient}</td><td>{m.subject}</td><td>{m.kind === 'agreement' ? 'Agreement link' : m.kind === 'invoice' ? 'Invoice' : 'Message'}</td>
        <td><Badge tone={(DELIVERY[m.delivery_status] ?? [m.delivery_status, 'muted'])[1]}>{(DELIVERY[m.delivery_status] ?? [m.delivery_status])[0]}</Badge>{m.last_error && m.delivery_status !== 'delivered' && <><br /><small className="err">{m.last_error}</small></>}</td>
        <td>{m.sent_by_name ?? '—'}</td></tr>
        {open === m.id && <tr><td colSpan={6}><pre className="email-body">{m.body}</pre></td></tr>}</Fragment>)}</tbody></table>}
  </div>;
}

// ───────────── Agreement information (what the service agreement needs) ─────────────
const MARITAL: [string, string][] = [['single', 'Single'], ['married', 'Married'], ['married_separated', 'Married, separated'], ['divorced', 'Divorced'], ['widowed', 'Widowed']];
const TAX: [string, string][] = [['single', 'Single'], ['married_joint', 'Married filing jointly'], ['married_separate', 'Married filing separately'], ['head_of_household', 'Head of household'], ['qualifying_surviving_spouse', 'Qualifying surviving spouse'], ['not_filed', 'Did not file']];
const INCOME_DOC: [string, string][] = [['paystubs', 'Pay stubs (30–31 consecutive days)'], ['tax_return', 'Most recent tax return'], ['no_income', 'No income'], ['other', 'Other']];
const MONEY_KEYS = ['estimated_new_payment_minor', 'estimated_total_balance_minor', 'annual_income_minor', 'fee_total_minor', 'monthly_assurance_fee_minor', 'spouse_agi_minor', 'spouse_federal_debt_minor'];
const INT_KEYS = ['number_of_loans', 'family_size'];
const TEXT_KEYS = ['alternate_phone', 'new_program', 'estimated_term', 'loan_status', 'id_state', 'fsa_username', 'employer_name', 'employer_address', 'employer_phone',
  'marital_status', 'tax_filing_status', 'income_documentation', 'residence_state', 'ref1_name', 'ref1_phone', 'ref1_address', 'ref1_relationship', 'ref2_name', 'ref2_phone', 'ref2_address', 'ref2_relationship'];

export function ServiceInfo({ leadId, run, onSaved, fileType }: { leadId: string; run: Run; onSaved?: () => void; fileType?: string }) {
  const { can } = useApp(); const d = useLoad(() => api(`/crm/clients/${leadId}/service-info`), [leadId]);
  const [f, setF] = useState<any>(null); const [errs, setErrs] = useState<Record<string, string>>({});
  const [lv, setLv] = useState(0); const [layout, setLayout] = useState<any>(null);
  useEffect(() => { let live = true; api<any>('/designer/effective/layout/service_info').then((r) => { if (live) setLayout(r.effective?.sections?.length ? r.effective : null); }).catch(() => { if (live) setLayout(null); }); return () => { live = false; }; }, [lv]);
  const sg = useGrid('service_info'); const bv = builtinView(sg.doc, fileType); const [aiEdit, setAiEdit] = useState(false);
  // sections made for one kind of file (e.g. the MCA application for MCA Financing) show only on those files
  const shown = layout ? { ...layout, sections: layout.sections.filter((s: any) => !s.file_types?.length || (fileType && s.file_types.includes(fileType))) } : null;
  const [dirty, setDirty] = useState(false);   // while editing, live updates from other users do not overwrite the form
  useEffect(() => {
    if (!d.data || dirty) return;
    const v: any = { id_number: '', fsa_password: '' };
    for (const k of TEXT_KEYS) v[k] = d.data[k] ?? '';
    for (const k of MONEY_KEYS) v[k] = dollars(d.data[k]);
    for (const k of INT_KEYS) v[k] = d.data[k] ?? '';
    v.pslf_candidate = d.data.pslf_candidate === null || d.data.pslf_candidate === undefined ? '' : d.data.pslf_candidate ? 'yes' : 'no';
    v.draft_schedule = (d.data.draft_schedule ?? []).map((r: any) => ({ date: r.date, amount: dollars(r.amount_minor) }));
    v.custom = { ...(d.data.custom ?? {}) };
    setF(v);
  }, [d.data, dirty]);
  if (!f) return <div className="slf-pane"><p className="muted">Loading…</p></div>;
  const ro = !can('crm.write');
  const set = (k: string) => (e: any) => { setF({ ...f, [k]: e.target.value }); setDirty(true); };
  // built-in fields as the super admin set them (renamed or hidden: ⚙ Customize)
  const inp = (k: string, label: string, props: any = {}) => (!bv.field(k) ? null : <Field label={bv.label(k, label)} hint={errs[k]}><input aria-label={bv.label(k, label)} disabled={ro} value={f[k] ?? ''} onChange={set(k)} {...props} /></Field>);
  const sel = (k: string, label: string, opts: [string, string][]) => (!bv.field(k) ? null : <Field label={bv.label(k, label)} hint={errs[k]}><select aria-label={bv.label(k, label)} disabled={ro} value={f[k] ?? ''} onChange={set(k)}><option value="">— select —</option>{opts.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></Field>);
  const genDrafts = () => {
    const n = Number(window.prompt('Number of monthly drafts (1–24):', '3')); if (!Number.isInteger(n) || n < 1 || n > 24) return;
    const start = window.prompt('First draft date (YYYY-MM-DD):', new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)); if (!start || !/^\d{4}-\d{2}-\d{2}$/.test(start)) return;
    const total = toMinor(f.fee_total_minor); if (!total || Number.isNaN(total)) { window.alert('Enter the total service fee first.'); return; }
    const each = Math.floor(total / n); const [y, m, day] = start.split('-').map(Number);
    setDirty(true); setF({ ...f, draft_schedule: Array.from({ length: n }, (_, i) => { const dt = new Date(Date.UTC(y, m - 1 + i, Math.min(day, 28))); return { date: dt.toISOString().slice(0, 10), amount: dollars(i === n - 1 ? total - each * (n - 1) : each) }; }) });
  };
  const save = () => run(async () => {
    setErrs({});
    const b: any = {};
    for (const k of TEXT_KEYS) b[k] = String(f[k] ?? '').trim() || null;
    for (const k of MONEY_KEYS) {
      const v = toMinor(f[k]);
      if (Number.isNaN(v)) { setErrs({ [k]: 'Enter an amount like 1250.00' }); throw new Error('Check the amounts'); }
      if (k !== 'monthly_assurance_fee_minor' || v !== null) b[k] = v;
    }
    for (const k of INT_KEYS) b[k] = f[k] === '' || f[k] === null ? null : Number(f[k]);
    b.pslf_candidate = f.pslf_candidate === '' ? null : f.pslf_candidate === 'yes';
    if (f.id_number.trim()) b.id_number = f.id_number.trim();
    if (f.fsa_password) b.fsa_password = f.fsa_password;
    b.draft_schedule = f.draft_schedule.filter((r: any) => r.date && r.amount).map((r: any) => ({ date: r.date, amount_minor: toMinor(r.amount) }));
    const custom = changedCustom(layout, d.data.custom ?? {}, f.custom);
    if (Object.keys(custom).length) b.custom = custom;
    try { const out = await api(`/crm/clients/${leadId}/service-info`, { method: 'PUT', body: b }); d.setData(out); setDirty(false); onSaved?.(); } catch (e) { setErrs(fieldErrs(e)); throw e; }
  }, 'Agreement information saved');
  return <div className="slf-pane service-info">
    <div className="row between wrap"><p className="slf-hint">Everything the agreements need. Name, address, phone, email, SSN and date of birth come from the profile on the left; the payment card from the Credit Cards tab. Generate the agreement from the Docs tab.</p>
      {can('designer.write') && <button className="btn sm btn-ghost" onClick={() => setAiEdit(true)} title="Add, rename, reorder and delete sections and fields — for everyone">⚙ Customize</button>}</div>
    {aiEdit && <AgreementInfoEditor layout={layout} grid={sg.doc} onClose={() => setAiEdit(false)} onSaved={() => { setAiEdit(false); setLv((x) => x + 1); sg.reload(); }} />}
    {bv.section('s1') && <fieldset className="custom-section"><legend>{bv.title('s1', 'Section 1 · Client information')}</legend><div className="form-grid">{inp('alternate_phone', 'Alternate phone', { type: 'tel' })}</div></fieldset>}
    {bv.section('s2') && <fieldset className="custom-section"><legend>{bv.title('s2', 'Section 2 · Estimated summary of current federal student loans')}</legend><div className="form-grid">
      {inp('new_program', 'New program', { placeholder: 'e.g. IDR, PSLF, Consolidation' })}{inp('estimated_term', 'Estimated term', { placeholder: 'e.g. 20 years' })}
      {inp('estimated_new_payment_minor', 'Estimated new loan payment ($)', { inputMode: 'decimal' })}{inp('estimated_total_balance_minor', 'Estimated total federal loan balance ($)', { inputMode: 'decimal', placeholder: 'blank = sum of federal loans on file' })}
      {inp('loan_status', 'Loan status', { placeholder: 'e.g. In repayment' })}{inp('number_of_loans', 'Number of loans', { type: 'number', min: 0, placeholder: 'blank = count on file' })}
    </div></fieldset>}
    {bv.section('s3') && <fieldset className="custom-section"><legend>{bv.title('s3', 'Section 3 · Required paperwork information')}</legend><div className="form-grid">
      {bv.field('id_number') && <Field label={bv.label('id_number', "Driver's license / ID number")} hint={errs.id_number ?? (d.data.id_number_masked ? `On file: ${d.data.id_number_masked} — type to replace` : 'Stored encrypted')}><input aria-label="ID number" disabled={ro} autoComplete="off" value={f.id_number} onChange={set('id_number')} /></Field>}
      {bv.field('id_state') && <Field label={bv.label('id_state', 'ID state')} hint={errs.id_state}><select aria-label="ID state" disabled={ro} value={f.id_state ?? ''} onChange={set('id_state')}><option value="">—</option>{US_STATES.map((s) => <option key={s}>{s}</option>)}</select></Field>}
      {inp('fsa_username', 'FSA username', { autoComplete: 'off' })}
      {bv.field('fsa_password') && <Field label={bv.label('fsa_password', 'FSA password')} hint={errs.fsa_password ?? (d.data.fsa_password_set ? 'On file (encrypted) — type to replace' : 'Stored encrypted; printed on the signed agreement')}>
        <span className="row"><input aria-label="FSA password" type="password" autoComplete="new-password" disabled={ro} value={f.fsa_password ?? ''} onChange={set('fsa_password')} />
          {d.data.fsa_password_set && can('crm.pii') && <button type="button" className="btn sm btn-ghost" onClick={() => { const reason = window.prompt('Reason for viewing the FSA password (recorded in the audit log):'); if (reason) run(async () => { const r = await api(`/crm/clients/${leadId}/service-info/reveal-fsa`, { body: { reason } }); window.alert(`FSA password: ${r.fsa_password}`); }); }}>Reveal</button>}</span></Field>}
      {inp('employer_name', 'Employer name')}{inp('employer_address', 'Employer street address')}{inp('employer_phone', 'Employer phone', { type: 'tel' })}
      {sel('income_documentation', 'Form of documented income', INCOME_DOC)}{sel('pslf_candidate', 'PSLF candidate', [['yes', 'Yes'], ['no', 'No']])}
    </div><small className="muted">The FSA password is provided by the client under the Limited Power of Attorney; it is encrypted and every view is logged.</small></fieldset>}
    {bv.section('household') && <HouseholdFields f={f} set={set} inp={inp} sel={sel} ro={ro} errs={errs} title={bv.title('household', 'Household & taxes (Student Loan Calculator)')} showState={bv.field('residence_state')} stateLabel={bv.label('residence_state', 'State of residence')} />}
    {bv.section('references') && <fieldset className="custom-section"><legend>{bv.title('references', 'References · two people at different addresses, no PO Boxes, not living with the client, inside the U.S.')}</legend><div className="form-grid">
      {inp('ref1_name', 'Reference 1 full name')}{inp('ref1_phone', 'Reference 1 phone', { type: 'tel' })}{inp('ref1_address', 'Reference 1 permanent address')}{inp('ref1_relationship', 'Reference 1 relationship')}
      {inp('ref2_name', 'Reference 2 full name')}{inp('ref2_phone', 'Reference 2 phone', { type: 'tel' })}{inp('ref2_address', 'Reference 2 permanent address')}{inp('ref2_relationship', 'Reference 2 relationship')}
    </div></fieldset>}
    {bv.section('exhibit_a') && <fieldset className="custom-section"><legend>{bv.title('exhibit_a', 'Exhibit A · fees and draft schedule')}</legend>
      <p className="small muted">When the client has an enrollment plan, the agreement's Draft Schedule is filled from the <b>Enrollment</b> tab (every payment date and amount). The rows below are used only for clients without a plan.</p>
      <div className="form-grid">
      {inp('fee_total_minor', 'Total service fee ($)', { inputMode: 'decimal' })}{inp('monthly_assurance_fee_minor', 'Monthly assurance fee ($)', { inputMode: 'decimal' })}
    </div>
      <table className="table compact"><thead><tr><th>#</th><th>Draft date</th><th>Amount ($)</th><th /></tr></thead><tbody>
        {f.draft_schedule.map((r: any, i: number) => <tr key={i}><td>{i + 1}</td>
          <td><input aria-label={`Draft ${i + 1} date`} type="date" disabled={ro} value={r.date} onChange={(e) => { const s = [...f.draft_schedule]; s[i] = { ...r, date: e.target.value }; setF({ ...f, draft_schedule: s }); setDirty(true); }} /></td>
          <td><input aria-label={`Draft ${i + 1} amount`} inputMode="decimal" disabled={ro} value={r.amount} onChange={(e) => { const s = [...f.draft_schedule]; s[i] = { ...r, amount: e.target.value }; setF({ ...f, draft_schedule: s }); setDirty(true); }} /></td>
          <td>{!ro && <button className="btn sm btn-ghost" aria-label={`Remove draft ${i + 1}`} onClick={() => { setF({ ...f, draft_schedule: f.draft_schedule.filter((_: any, j: number) => j !== i) }); setDirty(true); }}>×</button>}</td></tr>)}
      </tbody></table>
      {!ro && <div className="row"><button className="btn sm" disabled={f.draft_schedule.length >= 24} onClick={() => { setF({ ...f, draft_schedule: [...f.draft_schedule, { date: '', amount: '' }] }); setDirty(true); }}>+ Add draft</button>
        <button className="btn sm" onClick={genDrafts}>Split the fee into monthly drafts…</button>
        <small className="muted">Drafts total ${f.draft_schedule.reduce((s: number, r: any) => s + (Number(r.amount) || 0), 0).toFixed(2)}{f.fee_total_minor ? ` of $${Number(f.fee_total_minor).toFixed(2)}` : ''}</small></div>}
    </fieldset>}
    {shown && shown.sections.length > 0 && <CustomFieldsForm layout={shown} value={f.custom} onChange={(c) => { setF({ ...f, custom: c }); setDirty(true); }} errors={errs} disabled={ro} />}
    {errs._ && <small className="err" role="alert">{errs._}</small>}
    {!ro && <div className="row sticky-actions"><button className="btn btn-gold" onClick={save}>Save agreement information</button></div>}
  </div>;
}

/** How the client files taxes, household and spouse figures — the Student Loan Calculator facts (also on Loan Programs). */
function HouseholdFields({ f, set, inp, sel, ro, errs, title = 'Household & taxes (Student Loan Calculator)', showState = true, stateLabel = 'State of residence' }: { f: any; set: (k: string) => (e: any) => void; inp: (k: string, l: string, p?: any) => any; sel: (k: string, l: string, o: [string, string][]) => any; ro: boolean; errs: Record<string, string>; title?: string; showState?: boolean; stateLabel?: string }) {
  const joint = f.tax_filing_status === 'married_joint';
  return <fieldset className="custom-section"><legend>{title}</legend><div className="form-grid">
    {sel('tax_filing_status', 'Tax filing status', TAX)}{sel('marital_status', 'Marital status', MARITAL)}
    {inp('annual_income_minor', 'Annual adjusted gross income ($)', { inputMode: 'decimal' })}{inp('family_size', 'Family size', { type: 'number', min: 1, max: 30 })}
    {inp('spouse_agi_minor', 'Annual adjusted gross income — spouse ($)', { inputMode: 'decimal', placeholder: joint ? '' : 'used when married filing jointly' })}
    {inp('spouse_federal_debt_minor', 'Spouse federal student loan debt ($)', { inputMode: 'decimal', placeholder: joint ? '' : 'used when married filing jointly' })}
    {showState && <Field label={stateLabel} hint={errs.residence_state ?? 'blank = the state on the client\'s address'}><select aria-label="State of residence" disabled={ro} value={f.residence_state ?? ''} onChange={set('residence_state')}><option value="">—</option>{US_STATES.map((s) => <option key={s}>{s}</option>)}</select></Field>}
  </div></fieldset>;
}

// ───────────── Docs: generate the service agreement from the CRM ─────────────
const PROFILE_KEYS = ['client_ssn', 'client_dob', 'street_address', 'primary_phone', 'client_email', 'client_full_name', 'client_id'];
export function AgreementFromCrm({ leadId, run, goTo }: { leadId: string; run: Run; goTo: (view: string) => void }) {
  const { can } = useApp();
  const tpls = useLoad(() => (can('agreements.read') ? api<any[]>('/agreements/templates').then((l) => l.filter((t) => t.status === 'approved')) : Promise.resolve([])));
  const [tid, setTid] = useState('');
  const d = useLoad(() => api(`/crm/clients/${leadId}/agreement-data${tid ? `?template_id=${tid}` : ''}`), [leadId, tid]);
  const [showAll, setShowAll] = useState(false); const [err, setErr] = useState<unknown>(null); const [result, setResult] = useState<any>(null);
  const { me, refresh } = useApp(); const [adopting, setAdopting] = useState(false); const [adoptBusy, setAdoptBusy] = useState(false);
  if (d.error) return <ErrorNote error={d.error} />;
  if (!d.data) return <p className="muted">Checking the client record…</p>;
  const a = d.data; const where = (key: string) => (key.startsWith('card_') ? 'cards' : PROFILE_KEYS.includes(key) || key === 'assigned_agent' ? 'profile' : 'service');
  const generate = (send: boolean) => run(async () => {
    setErr(null);
    try { const r = await api(`/crm/clients/${leadId}/agreement`, { body: { send, template_id: a.template.id } }); setResult(r); d.reload(); }
    catch (e) {
      // only the client signs: the sender's own signature must be adopted first — open the Signature Manager right here
      if (e instanceof ApiError && e.code === 'agent_signature_required' && (e.details as any)?.is_me) { setAdopting(true); throw new Error('Adopt your signature first — the Signature Manager is open. The agreement is sent as soon as you adopt it.'); }
      setErr(e); throw e;
    }
  }, send ? 'Agreement generated and sent for signature' : 'Agreement generated as a draft');
  const adoptAndSend = async (s: Adopted) => {
    setAdoptBusy(true); setErr(null);
    try {
      // an edited name becomes the user's name everywhere (confirmed), then the signature is adopted under it
      if (me && s.name.trim().toLowerCase() !== me.user.display_name.trim().toLowerCase()) {
        if (!window.confirm(`Change your name everywhere from "${me.user.display_name}" to "${s.name}"?

Agreements, emails and assignments will show "${s.name}". Your login stays the same.`)) { setAdoptBusy(false); return; }
        await api('/auth/profile', { method: 'PUT', body: { display_name: s.name } }); await refresh();
      }
      await api('/auth/signature', { method: 'PUT', body: { signature_name: s.name, signature_image: s.image, initials_image: s.initialsImage, style: s.style, auto_sign: true } });
      setAdopting(false); await d.reload(); generate(true);
    } catch (e) { setErr(e); setAdopting(false); } finally { setAdoptBusy(false); }
  };
  return <div className="note sa-panel">
    <div className="row between wrap"><h4>{a.template.name} v{a.template.version}</h4><Badge tone={a.missing_required.length ? 'warn' : 'ok'}>{a.filled}/{a.total} fields from the CRM</Badge></div>
    {(tpls.data?.length ?? 0) > 1 && <Field label="Agreement to send"><select aria-label="Agreement to send" value={a.template.id} onChange={(e) => { setResult(null); setTid(e.target.value); }}>
      {tpls.data!.map((t: any) => <option key={t.id} value={t.id}>{t.name} — {t.language === 'es' ? 'Español' : 'English'} · v{t.version}</option>)}</select></Field>}
    {a.missing_required.length > 0 && <div className="error-note"><b>Required before sending:</b> {a.missing_required.map((m: any) => <button key={m.key} className="btn-link" onClick={() => goTo(where(m.key))}>{m.label}</button>)}</div>}
    {a.missing_optional.length > 0 && <p className="small muted">Still empty (optional): {a.missing_optional.map((m: any) => m.label).join(' · ')}. <button className="btn-link" onClick={() => goTo('service')}>Complete agreement information</button></p>}
    {a.agent && <p className="small">Agent signature ({a.agent.signs.join(', ')}): <b>{a.agent.name ?? me?.user.display_name}</b> (you — the person who sends signs for Student Loans Solutions)
      {a.agent.auto ? <> — your adopted signature is already on the agreement when the client opens it; only the client signs.</> : <> — <span className="bad-text">no adopted signature yet</span>: when you press Generate &amp; send, you create it once (takes a few seconds), then it is placed on every agreement you send.</>}</p>}
    {adopting && me && <SignatureManager defaultName={me.user.display_name} busy={adoptBusy} title="Adopt your signature to send" confirmLabel="Adopt & Send"
      nameHint={`Pre-filled with your name (${me.user.email}). You can edit it; it then changes everywhere.`}
      onAdopt={adoptAndSend} onCancel={() => setAdopting(false)} />}
    {adopting && <p className="small">Your signature goes on the agreement for Student Loans Solutions, so the client only signs their part. It is saved to My Account → My signature and used on every agreement you send.</p>}
    <button className="btn-link" onClick={() => setShowAll(!showAll)}>{showAll ? 'Hide' : 'Preview'} the values that will be placed in the agreement</button>
    {showAll && <table className="table compact"><tbody>{a.fields.map((x: any) => <tr key={x.key}><td>{x.label}{x.required && ' *'}</td><td>{x.value || <span className="muted">—</span>}</td></tr>)}
      <tr><td>Draft schedule</td><td>{a.draft_schedule.length ? a.draft_schedule.map((r: any) => `${r.date} $${r.amount}`).join(' · ') : <span className="muted">none</span>}</td></tr></tbody></table>}
    <p className="small muted">Every copy of the agreement — the client's review copy, the signed copy and the original on file — prints the full SSN, date of birth, ID and card number (never the CVV).</p>
    <ErrorNote error={err} />
    {result && <p className="ok-text" role="status">Agreement {result.status === 'sent' ? `sent to ${result.recipient} (${result.delivery === 'queued_external' ? 'sending — the status updates when the mail server accepts it' : 'held: email sending is off'})` : 'created as a draft — send it from the Agreement Center'}.</p>}
    {can('agreements.send') ? <div className="row">
      <button className="btn btn-gold" disabled={a.missing_required.length > 0} onClick={() => (a.agent && !a.agent.auto ? setAdopting(true) : generate(true))}>Generate &amp; send for signature</button>
      <button className="btn" disabled={a.missing_required.length > 0} onClick={() => generate(false)}>Generate draft only</button></div>
      : <p className="small muted">Your role cannot send agreements.</p>}
  </div>;
}
