/**
 * Signing emails (owner request 2026-12-06, modelled on Forth's ClixSign notifications, in Student Loans Solutions'
 * own branding): the company logo with its slogan, a greeting, a large "Review & Sign Now" (or "View Document")
 * button, "Do Not Share" / "Questions?" boxes, and the closer's email signature. Every value is HTML-escaped; the logo
 * is sent as an inline attachment (cid:sls-logo), so it shows without loading anything from the internet.
 * A plain-text version is always sent too.
 */
export const LOGO_CID = 'sls-logo';
export const COMPANY = {
  name: 'Student Loans Solutions', slogan: 'Your path to financial freedom…',
  email: 'info@studentloanssolutions.com', phone: '(619) 771-1959', address: '4045 Bonita Rd, Bonita, CA 91902',
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const lines = (s: string[]) => s.map(esc).join('<br>');

function layout(o: { preheader: string; heading: string; sub?: string; small?: string; bodyHtml: string; button?: { label: string; href: string }; closing: string[]; questionsName: string; recipient: string }) {
  const btn = o.button ? `<tr><td align="center" style="padding:8px 24px 26px"><a href="${esc(o.button.href)}" style="display:inline-block;background:#b8862b;color:#ffffff;font:700 18px Arial,Helvetica,sans-serif;letter-spacing:.5px;text-decoration:none;padding:15px 34px;border-radius:6px">${esc(o.button.label)}</a></td></tr>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(o.heading)}</title></head>
<body style="margin:0;background:#eef1f7;padding:20px 8px">
<span style="display:none;max-height:0;overflow:hidden">${esc(o.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #d9dfeb;border-radius:8px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;color:#1b2434">
 <tr><td align="center" style="padding:22px 24px 10px"><img src="cid:${LOGO_CID}" width="240" alt="${esc(COMPANY.name)} — ${esc(COMPANY.slogan)}" style="display:block;width:240px;max-width:70%;height:auto;border:0"></td></tr>
 <tr><td style="height:6px;background:linear-gradient(90deg,#1f4f9c,#ffffff 50%,#c8202f)"></td></tr>
 <tr><td align="center" style="padding:26px 24px 4px"><div style="font:700 24px Arial,Helvetica,sans-serif;color:#13205a">${esc(o.heading)}</div>${o.sub ? `<div style="font:400 20px Arial,Helvetica,sans-serif;color:#13205a;margin-top:4px">${esc(o.sub)}</div>` : ''}${o.small ? `<div style="font-size:13px;color:#6b7598;margin-top:10px">${esc(o.small)}</div>` : ''}</td></tr>
 <tr><td style="padding:14px 40px 18px;font-size:15px;line-height:1.55;text-align:center;border-bottom:1px solid #eef1f7">${o.bodyHtml}</td></tr>
 ${btn}
 <tr><td style="padding:0 40px 22px;font-size:15px;line-height:1.5">Sincerely,<br><b>${lines(o.closing.slice(0, 1))}</b>${o.closing.length > 1 ? `<br>${lines(o.closing.slice(1))}` : ''}</td></tr>
 <tr><td style="background:#f6f7fb;border-top:1px solid #e1e5ef;padding:18px 24px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
   <td valign="top" width="50%" style="padding-right:12px;font-size:13px;line-height:1.45"><div style="font:700 17px Arial,Helvetica,sans-serif;margin-bottom:6px">Do Not Share</div>This email contains a secure link to your document. Please do not share this email or link with others.</td>
   <td valign="top" width="50%" style="padding-left:12px;font-size:13px;line-height:1.45"><div style="font:700 17px Arial,Helvetica,sans-serif;margin-bottom:6px">Questions?</div>If you have any questions about this document, please contact <b>${esc(o.questionsName)}</b> at ${esc(COMPANY.name)}: ${esc(COMPANY.phone)} · <a href="mailto:${esc(COMPANY.email)}" style="color:#1f4f9c">${esc(COMPANY.email)}</a></td>
  </tr></table></td></tr>
 <tr><td style="padding:14px 24px;font-size:11px;line-height:1.45;color:#7a839e">This message was sent to you by ${esc(COMPANY.name)}, ${esc(COMPANY.address)}. The information in this message is confidential and intended only for the person named. If you are not the intended recipient, please delete this message.</td></tr>
 <tr><td style="background:#13205a;color:#ffffff;padding:14px 24px;font-size:12px"><b>${esc(COMPANY.name)}</b> · ${esc(COMPANY.slogan)}<br>This message is intended for delivery to ${esc(o.recipient)}</td></tr>
</table></td></tr></table></body></html>`;
}

export function signingRequestEmail(o: { clientName: string; title: string; link: string; expires: string; signerNo: number; signerCount: number; closing: string[]; agentName: string; recipient: string }) {
  const subject = `Signature requested: ${o.title}`;
  const text = [
    `Hi ${o.clientName},`, '', 'Your electronic signature is requested.', `You are signer ${o.signerNo} of ${o.signerCount} on this document: ${o.title}`, '',
    'Review and sign securely here (no account or password needed):', o.link, '',
    `This personal link expires on ${o.expires} and can be used only by you. Please do not share this email or link.`,
    'You will be asked to agree to electronic records before signing, and you will receive a copy of the signed agreement.', '',
    'Sincerely,', ...o.closing,
  ].join('\n');
  const html = layout({
    preheader: `Your electronic signature is requested: ${o.title}`, heading: `Hi ${o.clientName}`, sub: 'Your Electronic Signature Is Requested',
    small: `You are signer ${o.signerNo} of ${o.signerCount} on this document`,
    bodyHtml: `<b>${esc(o.title)}</b><br><span style="color:#44507a">Please review and sign your agreement. No account or password is needed.<br>This personal link expires on ${esc(o.expires)}.</span>`,
    button: { label: 'REVIEW & SIGN NOW', href: o.link }, closing: o.closing, questionsName: o.agentName, recipient: o.recipient,
  });
  return { subject, text, html };
}

export function signedCopyEmail(o: { clientName: string; title: string; link: string | null; signedOn: string; closing: string[]; agentName: string; recipient: string; expires: string }) {
  const subject = `Document successfully signed: ${o.title}`;
  const text = [
    `Hi ${o.clientName},`, '', `Congratulations — all signers signed "${o.title}" on ${o.signedOn}.`,
    ...(o.link ? ['', 'View and download your copy for your records:', o.link, `This link works until ${o.expires}.`] : ['', `${COMPANY.name} will provide your signed copy.`]),
    '', 'Keep the Notice of Cancellation page: you may cancel within 3 business days of signing (5 days in Alaska).', '',
    'Sincerely,', ...o.closing,
  ].join('\n');
  const html = layout({
    preheader: `Your agreement is signed: ${o.title}`, heading: 'Document Successfully Signed',
    bodyHtml: `Congratulations, all the signers successfully signed <b>${esc(o.title)}</b> on ${esc(o.signedOn)}.${o.link ? ` You may view the completed document and download a copy for your records with the button below (available until ${esc(o.expires)}).` : ` ${esc(COMPANY.name)} will provide your signed copy.`}<br><span style="color:#44507a;font-size:13px">Keep the Notice of Cancellation page: you may cancel within 3 business days of signing (5 days in Alaska).</span>`,
    button: o.link ? { label: 'VIEW DOCUMENT', href: o.link } : undefined, closing: o.closing, questionsName: o.agentName, recipient: o.recipient,
  });
  return { subject, text, html };
}
