/** CRM agreement status on a client record (maintained by the server's Agreement Center on every transition). */
export const AGREEMENT_LABEL: Record<string, string> = {
  draft: 'Draft', pending_signature: 'Pending Signature', sent: 'Sent', signed: 'Signed', declined: 'Declined', expired: 'Expired', voided: 'Voided',
};
export const agreementTone = (s?: string | null) =>
  s === 'signed' ? 'ok' : s === 'sent' ? 'cyan' : s === 'pending_signature' ? 'warn' : s === 'declined' || s === 'voided' ? 'bad' : s === 'expired' ? 'muted' : 'gold';
/** Delivery evidence for one outbox message, in plain words (never claims delivery without a mail-server answer). */
export const deliveryText = (d: { delivery_status: string; recipient: string; attempts?: number; last_error?: string | null }) =>
  d.delivery_status === 'delivered' ? `Accepted by the mail server for ${d.recipient}`
  : d.delivery_status === 'failed' ? `Not delivered to ${d.recipient}: ${d.last_error ?? 'mail server refused'}`
  : d.delivery_status === 'queued_external' ? `Sending to ${d.recipient}${d.attempts ? ` (attempt ${d.attempts}${d.last_error ? `, last error: ${d.last_error}` : ''})` : ''}`
  : `Not sent: email delivery is not configured on this installation (held in the encrypted local outbox)`;
