/**
 * Federal student-loan repayment-plan ESTIMATES for the client file's Student Loan Programs tab.
 *
 * These are planning estimates, not official amounts: the Department of Education's Loan Simulator and the servicer are
 * authoritative. Assumptions (shown to staff with every result):
 *  - the loans are consolidated into a Direct Consolidation Loan: the rate is the balance-weighted average rounded UP to
 *    the nearest 1/8 %, and the standard/graduated term follows the consolidation balance tiers (10–30 years);
 *  - graduated payments rise every 24 months, the last being at most 3× the first, and never start below the interest;
 *  - extended plans (25 years) need more than $30,000;
 *  - income-driven plans keep income and family size flat; unpaid interest is tracked but not capitalized;
 *    PAYE and IBR-for-new-borrowers = 10 % of income above 150 % of the poverty guideline (20 years),
 *    IBR = 15 % (25 years), ICR = 20 % of income above 100 % of the guideline or the 12-year payment, whichever is lower
 *    (25 years); PAYE and IBR payments never exceed the 10-year standard payment;
 *  - married filing jointly: income = client + spouse; when the spouse also has federal loans, the income-driven payment is
 *    split by each spouse's share of the combined federal debt. Married filing separately: the client's income only;
 *  - poverty guidelines: HHS 2025 (48 states + DC, Alaska, Hawaii).
 * Plans created or closed by 2025–2026 legislation (e.g. the Repayment Assistance Plan) are not modelled here; staff
 * add them with the official figures through "Manually Add Program".
 */
export const POVERTY_YEAR = 2025;
const POVERTY: Record<'contiguous' | 'AK' | 'HI', [number, number]> = { contiguous: [15_650, 5_500], AK: [19_550, 6_880], HI: [17_990, 6_330] };
export const povertyGuideline = (familySize: number, state?: string | null) => {
  const [base, add] = POVERTY[state === 'AK' || state === 'HI' ? state : 'contiguous'];
  return base + add * Math.max(0, Math.min(30, familySize) - 1);
};

export type LoanIn = { balance_minor: number; apr_bp: number };
export type Household = { agi_minor: number | null; family_size: number | null; state: string | null;
  /** How the client files taxes; spouse figures matter only when married filing jointly. */
  filing?: string | null; spouse_agi_minor?: number | null; spouse_debt_minor?: number | null };
export type PlanEstimate = { plan_key: string; name: string; months: number; initial_payment_minor: number; final_payment_minor: number; total_paid_minor: number; interest_minor: number; forgiven_minor: number };
export type Estimates = { plans: PlanEstimate[]; skipped: { plan: string; reason: string }[]; assumptions: Record<string, unknown> };

const cents = (d: number) => Math.max(0, Math.round(d * 100));
export const consolidationTermMonths = (balance: number) => (balance < 7_500 ? 120 : balance < 10_000 ? 144 : balance < 20_000 ? 180 : balance < 40_000 ? 240 : balance < 60_000 ? 300 : 360);
const amortized = (B: number, r: number, n: number) => (r === 0 ? B / n : (B * r) / (1 - Math.pow(1 + r, -n)));

/** Month-by-month simulation; payments go to accrued interest first. */
function simulate(B: number, r: number, paymentFor: (month: number) => number, maxMonths: number) {
  let principal = B; let unpaid = 0; let total = 0; let first = -1; let last = 0; let m = 0;
  while (m < maxMonths && principal + unpaid > 0.005) {
    m++;
    unpaid += principal * r;
    const pay = Math.min(Math.max(0, paymentFor(m)), principal + unpaid);
    const toInterest = Math.min(pay, unpaid);
    unpaid -= toInterest; principal -= pay - toInterest;
    total += pay; if (first < 0) first = pay; last = pay;
  }
  const left = principal + unpaid > 0.005 ? principal + unpaid : 0;
  return { months: m, first: Math.max(0, first), last, total, interest: total - (B - principal), forgiven: left };
}

function graduated(B: number, r: number, n: number) {
  return simulate(B, r, graduatedPayment(B, r, n), n);
}
/** The graduated payment for month m (1-based). */
function graduatedPayment(B: number, r: number, n: number): (m: number) => number {
  const steps = Math.ceil(n / 24); const v = 1 / (1 + r);
  /** Present value of payments 1, g, g², … (each held 24 months) per $1 of first payment. */
  const pvFactor = (g: number) => {
    let pv = 0;
    for (let j = 0; j < steps; j++) {
      const len = Math.min(24, n - 24 * j);
      const annuity = r === 0 ? len : (1 - Math.pow(v, len)) / r;
      pv += Math.pow(g, j) * annuity * Math.pow(v, 24 * j);
    }
    return pv;
  };
  let g = steps > 1 ? Math.pow(3, 1 / (steps - 1)) : 1;        // last payment = 3 × first
  let p0 = B / pvFactor(g);
  if (p0 < B * r && steps > 1) {
    // The first payment may not be below the interest: start at the interest and lower the growth so the loan still
    // finishes at the end of the term (bisection on g; pvFactor grows with g).
    p0 = B * r; let lo = 1; let hi = g;
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (p0 * pvFactor(mid) < B) lo = mid; else hi = mid; }
    g = hi;
  }
  return (m) => p0 * Math.pow(g, Math.floor((m - 1) / 24));
}

export function estimatePlans(loans: LoanIn[], hh: Household): Estimates {
  const totalMinor = loans.reduce((s, l) => s + l.balance_minor, 0);
  const B = totalMinor / 100;
  const weighted = loans.reduce((s, l) => s + l.balance_minor * l.apr_bp, 0) / Math.max(1, totalMinor) / 100;   // percent
  const ratePct = Math.ceil(weighted * 8 - 1e-9) / 8;
  const r = ratePct / 100 / 12;
  const term = consolidationTermMonths(B);
  const plans: PlanEstimate[] = []; const skipped: { plan: string; reason: string }[] = [];
  const out = (plan_key: string, name: string, s: ReturnType<typeof simulate>) => plans.push({ plan_key, name, months: s.months, initial_payment_minor: cents(s.first), final_payment_minor: cents(s.last),
    total_paid_minor: cents(s.total), interest_minor: cents(Math.max(0, s.interest)), forgiven_minor: cents(s.forgiven) });
  out('standard', 'Standard', simulate(B, r, () => amortized(B, r, term), term));
  out('graduated', 'Graduated', graduated(B, r, term));
  if (B > 30_000) {
    out('extended_fixed', 'Extended Fixed', simulate(B, r, () => amortized(B, r, 300), 300));
    out('extended_graduated', 'Extended Graduated', graduated(B, r, 300));
  } else skipped.push({ plan: 'Extended', reason: 'requires more than $30,000 in federal loans' });
  const size = Math.max(1, hh.family_size ?? 1);
  const pg = povertyGuideline(size, hh.state);
  if (hh.agi_minor == null) skipped.push({ plan: 'Income-driven plans', reason: 'add the current annual income in Agreement Info' });
  else {
    const joint = hh.filing === 'married_joint';
    const agi = (hh.agi_minor + (joint ? hh.spouse_agi_minor ?? 0 : 0)) / 100; const std10 = amortized(B, r, 120);
    const spouseDebt = joint ? (hh.spouse_debt_minor ?? 0) / 100 : 0;
    const share = spouseDebt > 0 ? B / (B + spouseDebt) : 1;          // the client's share of the household's federal debt
    const d150 = Math.max(0, agi - 1.5 * pg); const d100 = Math.max(0, agi - pg);
    const paye = Math.min((0.10 * d150 * share) / 12, std10); const ibr = Math.min((0.15 * d150 * share) / 12, std10); const icr = Math.min((0.20 * d100 * share) / 12, amortized(B, r, 144));
    out('paye', 'Pay As You Earn (PAYE)', simulate(B, r, () => paye, 240));
    out('ibr', 'Income-Based Repayment (IBR)', simulate(B, r, () => ibr, 300));
    out('ibr_new', 'IBR For New Borrowers', simulate(B, r, () => paye, 240));
    out('icr', 'Income-Contingent Repayment (ICR)', simulate(B, r, () => icr, 300));
  }
  return { plans, skipped, assumptions: { balance_minor: totalMinor, loans: loans.length, weighted_rate_pct: Math.round(weighted * 1000) / 1000, consolidation_rate_pct: ratePct,
    standard_term_months: term, agi_minor: hh.agi_minor, family_size: size, filing: hh.filing ?? null,
    household_agi_minor: hh.agi_minor == null ? null : hh.agi_minor + (hh.filing === 'married_joint' ? hh.spouse_agi_minor ?? 0 : 0),
    spouse_debt_minor: hh.filing === 'married_joint' ? hh.spouse_debt_minor ?? 0 : null, state: hh.state, poverty_guideline: pg, poverty_year: POVERTY_YEAR } };
}

/** The plans the "details" view can show year by year. */
export const SCHEDULE_PLANS: Record<string, string> = {
  standard: 'Standard', graduated: 'Graduated', extended_fixed: 'Extended Fixed', extended_graduated: 'Extended Graduated',
  paye: 'Pay As You Earn (PAYE)', ibr: 'Income-Based Repayment (IBR)', ibr_new: 'IBR For New Borrowers', icr: 'Income-Contingent Repayment (ICR)',
};
const IDR: Record<string, { pct: number; mult: number; months: number; formula: string }> = {
  paye: { pct: 0.10, mult: 1.5, months: 240, formula: 'p = (agi − (pl × 1.5)) × 0.10 ÷ 12' },
  ibr_new: { pct: 0.10, mult: 1.5, months: 240, formula: 'p = (agi − (pl × 1.5)) × 0.10 ÷ 12' },
  ibr: { pct: 0.15, mult: 1.5, months: 300, formula: 'p = (agi − (pl × 1.5)) × 0.15 ÷ 12' },
  icr: { pct: 0.20, mult: 1.0, months: 300, formula: 'p = (agi − pl) × 0.20 ÷ 12' },
};
export type ScheduleRow = { year: number; agi_minor: number | null; poverty_minor: number | null; monthly_payment_minor: number; balance_minor: number };

/**
 * Year-by-year table for one plan ("details" on the Loans tab, like the PAYE worksheet): income grows by `agi_growth_pct`
 * and the poverty guideline by `poverty_growth_pct` each year; the payment is recalculated every 12 months; the remaining
 * balance (principal + unpaid interest) is shown at the end of each year, and what is left at the end of the term is the
 * amount forgiven. Same consolidation and household assumptions as estimatePlans. An estimate, not an official figure.
 */
export function planSchedule(loans: LoanIn[], hh: Household, planKey: string, opts: { agi_growth_pct: number; poverty_growth_pct: number }) {
  if (!SCHEDULE_PLANS[planKey]) throw new Error(`unknown plan ${planKey}`);
  const totalMinor = loans.reduce((s, l) => s + l.balance_minor, 0);
  const B = totalMinor / 100;
  const weighted = loans.reduce((s, l) => s + l.balance_minor * l.apr_bp, 0) / Math.max(1, totalMinor) / 100;
  const ratePct = Math.ceil(weighted * 8 - 1e-9) / 8;
  const r = ratePct / 100 / 12;
  const term = consolidationTermMonths(B);
  const pg = povertyGuideline(Math.max(1, hh.family_size ?? 1), hh.state);
  const idr = IDR[planKey];
  const g = opts.agi_growth_pct / 100; const pgr = opts.poverty_growth_pct / 100;
  let months: number; let payFor: (m: number) => number; let agiAt: ((y: number) => number) | null = null; let povAt: ((y: number) => number) | null = null;
  if (idr) {
    if (hh.agi_minor == null) throw new Error('income_missing');
    const joint = hh.filing === 'married_joint';
    const agi0 = (hh.agi_minor + (joint ? hh.spouse_agi_minor ?? 0 : 0)) / 100;
    const spouseDebt = joint ? (hh.spouse_debt_minor ?? 0) / 100 : 0;
    const share = spouseDebt > 0 ? B / (B + spouseDebt) : 1;
    const cap = planKey === 'icr' ? amortized(B, r, 144) : amortized(B, r, 120);
    agiAt = (y) => agi0 * Math.pow(1 + g, y); povAt = (y) => pg * Math.pow(1 + pgr, y);
    const a = agiAt; const p = povAt;
    payFor = (m) => { const y = Math.floor((m - 1) / 12); return Math.min((idr.pct * Math.max(0, a(y) - idr.mult * p(y)) * share) / 12, cap); };
    months = idr.months;
  } else {
    months = planKey.startsWith('extended') ? 300 : term;
    payFor = planKey.endsWith('graduated') ? graduatedPayment(B, r, months) : ((n) => { const pay = amortized(B, r, n); return () => pay; })(months);
  }
  // month-by-month, the same rules as simulate(); one row per year
  let principal = B; let unpaid = 0; let total = 0; let m = 0; const rows: ScheduleRow[] = [];
  while (m < months && principal + unpaid > 0.005) {
    const y = Math.floor(m / 12); let yearPay = 0;
    for (let k = 0; k < 12 && m < months && principal + unpaid > 0.005; k++) {
      m++;
      unpaid += principal * r;
      const pay = Math.min(Math.max(0, payFor(m)), principal + unpaid);
      if (k === 0) yearPay = pay;
      const toInterest = Math.min(pay, unpaid);
      unpaid -= toInterest; principal -= pay - toInterest; total += pay;
    }
    rows.push({ year: y + 1, agi_minor: agiAt ? cents(agiAt(y)) : null, poverty_minor: povAt ? cents(povAt(y)) : null,
      monthly_payment_minor: cents(yearPay), balance_minor: cents(principal + unpaid) });
  }
  const left = principal + unpaid > 0.005 ? principal + unpaid : 0;
  return { plan_key: planKey, name: SCHEDULE_PLANS[planKey], formula: idr?.formula ?? null, months: m, rows,
    total_paid_minor: cents(total), forgiven_minor: cents(left),
    total_debt_minor: totalMinor, weighted_rate_pct: Math.round(weighted * 100) / 100, consolidation_rate_pct: ratePct,
    poverty_minor: idr ? cents(pg) : null, poverty_year: POVERTY_YEAR, agi_growth_pct: opts.agi_growth_pct, poverty_growth_pct: opts.poverty_growth_pct };
}
