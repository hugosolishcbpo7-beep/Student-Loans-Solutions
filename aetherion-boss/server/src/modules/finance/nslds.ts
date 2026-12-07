/**
 * Reads the federal student aid file the client downloads from StudentAid.gov ("Download My Aid Data", the NSLDS text
 * file, lines of "Field Name:Value"). Only the loan sections are read — every line before the first "Loan Type Code" and
 * every non-loan line (student name, address, grants, …) is ignored, and the file itself is never stored.
 * Each loan starts at "Loan Type Code:"; when a loan lists several statuses or contacts, the first one (the current
 * one) is used.
 */
import crypto from 'node:crypto';

export type NsldsLoan = {
  ref: string; type_code: string; type: string; loan_program: string; school: string | null; loan_date: string | null;
  principal_minor: number; interest_minor: number; balance_minor: number; apr_bp: number | null;
  status_code: string | null; status: string | null; loan_status: string | null; servicer: string | null; repayment_plan: string | null; open: boolean;
  /** Everything the Loans tab shows for the loan (field names from the "Download My Aid Data File Layout", Oct. 2022). */
  detail: NsldsDetail;
};
export type NsldsDetail = {
  type_code: string; type: string; school: string | null; loan_date: string | null; repayment_begin_date: string | null;
  amount_minor: number; disbursed_minor: number; canceled_minor: number; principal_minor: number; interest_minor: number;
  rate_type: string | null; interest_rate: string | null; status_code: string | null; status: string | null; repayment_plan: string | null;
  consolidation_type: string | null;
};

/** Direct Consolidation Loan application loan-type category for each NSLDS loan type (the "Consolidation Type" column).
 *  Staff can change it per loan, and the super admin can edit the list of choices (Loans tab → Customize). */
export const CONSOLIDATION_TYPES = [
  'A-Subsidized Federal Stafford Loans', 'D-Direct Subsidized Loans', 'G-Unsubsidized Federal Stafford Loans', 'L-Direct Unsubsidized Loans',
  'Direct PLUS Loans (Graduate/Professional)', 'Direct PLUS Loans (Parent)', 'FFEL PLUS Loans (Graduate/Professional)', 'FFEL PLUS Loans (Parent)',
  'Direct Consolidation Loans (Subsidized)', 'Direct Consolidation Loans (Unsubsidized)', 'Direct PLUS Consolidation Loans', 'FFEL Consolidation Loans',
  'Federal Supplemental Loans for Students (SLS)', 'Federally Insured Student Loans (FISL)', 'Federal Perkins Loans', 'National Direct / Defense Student Loans (Perkins)', 'Other',
];
const CONSOLIDATION_BY_CODE: Record<string, string> = {
  D0: 'D-Direct Subsidized Loans', D1: 'D-Direct Subsidized Loans', D2: 'L-Direct Unsubsidized Loans', D8: 'L-Direct Unsubsidized Loans',
  D3: 'Direct PLUS Loans (Graduate/Professional)', D4: 'Direct PLUS Loans (Parent)', D5: 'Direct Consolidation Loans (Unsubsidized)', D6: 'Direct Consolidation Loans (Subsidized)',
  D9: 'Direct Consolidation Loans (Subsidized)', D7: 'Direct PLUS Consolidation Loans', SF: 'A-Subsidized Federal Stafford Loans', SU: 'G-Unsubsidized Federal Stafford Loans',
  SN: 'G-Unsubsidized Federal Stafford Loans', GB: 'FFEL PLUS Loans (Graduate/Professional)', PL: 'FFEL PLUS Loans (Parent)', CL: 'FFEL Consolidation Loans', RF: 'FFEL Consolidation Loans',
  SL: 'Federal Supplemental Loans for Students (SLS)', FI: 'Federally Insured Student Loans (FISL)', PU: 'Federal Perkins Loans', EU: 'Federal Perkins Loans',
  DU: 'National Direct / Defense Student Loans (Perkins)', NU: 'National Direct / Defense Student Loans (Perkins)',
};
export const consolidationTypeFor = (code: string) => CONSOLIDATION_BY_CODE[code.toUpperCase()] ?? null;

const cents = (v?: string) => { if (!v) return 0; const n = Number(v.replace(/[$,\s]/g, '')); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0; };
const isoDate = (v?: string) => { const m = v?.match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };

function program(code: string, desc: string) {
  const d = desc.toLowerCase();
  if (/perkins/.test(d)) return 'perkins';
  const direct = code.startsWith('D') || /direct/.test(d);
  if (!direct) return 'ffel';
  if (/consolidat/.test(d)) return 'direct_consolidation';
  if (/plus/.test(d)) return 'direct_plus';
  if (/unsub/.test(d)) return 'direct_unsubsidized';
  if (/sub/.test(d)) return 'direct_subsidized';
  return 'direct_unsubsidized';
}
function status(desc: string | null) {
  const d = (desc ?? '').toLowerCase();
  if (/default/.test(d)) return 'default';
  if (/forbear/.test(d)) return 'forbearance';
  if (/defer/.test(d)) return 'deferment';
  if (/grace/.test(d)) return 'grace';
  if (/school/.test(d)) return 'in_school';
  if (/repay/.test(d)) return 'in_repayment';
  return null;
}
const CLOSED = /paid in full|consolidated|cancel|discharg|transferred|^paid/i;

export function parseNslds(text: string): NsldsLoan[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const blocks: Map<string, string>[] = [];
  for (const raw of lines) {
    const i = raw.indexOf(':'); if (i < 1) continue;
    const k = raw.slice(0, i).trim(); const v = raw.slice(i + 1).trim();
    if (k === 'Loan Type Code') { blocks.push(new Map([[k, v]])); continue; }
    const cur = blocks[blocks.length - 1];
    if (!cur || !k.startsWith('Loan ')) continue;
    if (!cur.has(k)) cur.set(k, v);      // first occurrence = current status / contact
  }
  return blocks.map((b) => {
    const code = b.get('Loan Type Code') ?? ''; const type = b.get('Loan Type Description') || code || 'Federal loan';
    const principal = cents(b.get('Loan Outstanding Principal Balance')); const interest = cents(b.get('Loan Outstanding Interest Balance'));
    const rate = b.get('Loan Interest Rate')?.replace('%', '').trim();
    const apr = rate && Number.isFinite(Number(rate)) ? Math.round(Number(rate) * 100) : null;
    const statusDesc = b.get('Loan Status Description') || null;
    const date = isoDate(b.get('Loan Date'));
    const award = b.get('Loan Award ID')?.slice(0, 60) || null;
    const ref = award ?? 'h' + crypto.createHash('sha256').update([code, date, b.get('Loan Amount'), b.get('Loan Attending School Name')].join('|')).digest('hex').slice(0, 30);
    return {
      ref, type_code: code, type, loan_program: program(code, type), school: b.get('Loan Attending School Name') || null, loan_date: date,
      principal_minor: principal, interest_minor: interest, balance_minor: principal + interest, apr_bp: apr != null && apr >= 0 && apr <= 10000 ? apr : null,
      status_code: b.get('Loan Status') || null, status: statusDesc, loan_status: status(statusDesc),
      servicer: b.get('Loan Contact Name') || null, repayment_plan: b.get('Loan Repayment Plan Type Code Description') || b.get('Loan Repayment Plan Description') || null,
      open: principal + interest > 0 && !CLOSED.test(statusDesc ?? ''),
      detail: {
        type_code: code, type, school: b.get('Loan Attending School Name') || null, loan_date: date, repayment_begin_date: isoDate(b.get('Loan Repayment Begin Date')),
        amount_minor: cents(b.get('Loan Amount')), disbursed_minor: cents(b.get('Loan Disbursed Amount')), canceled_minor: cents(b.get('Loan Canceled Amount')),
        principal_minor: principal, interest_minor: interest, rate_type: b.get('Loan Interest Rate Type Description') || b.get('Loan Interest Rate Type Code') || null,
        interest_rate: rate ? `${rate}%` : null, status_code: b.get('Loan Status') || null, status: statusDesc,
        repayment_plan: b.get('Loan Repayment Plan Type Code Description') || b.get('Loan Repayment Plan Description') || null,
        consolidation_type: consolidationTypeFor(code),
      },
    };
  });
}
