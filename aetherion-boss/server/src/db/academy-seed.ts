/** Starter curriculum for the MCA Financing Academy (draft-reviewed content; instructors should review before certification use). */
import type { Db } from './pool.js';

const LESSONS: [string, string][] = [
  ['What a merchant cash advance is', `A merchant cash advance (MCA) is the purchase of a portion of a business's future receivables at a discount. It is generally structured as a commercial sale of receivables rather than a loan, which is why it is priced with a factor rate instead of an interest rate.

Key terms:
• Purchase price (advance amount): the money the funder pays the merchant.
• Factor rate: multiplier applied to the purchase price (for example 1.35).
• Purchased amount (payback): purchase price × factor rate.
• Specified percentage (holdback): the share of receivables remitted to the funder until the purchased amount is delivered.

Because the funder's recovery depends on the merchant's future sales, a true-sale MCA shares performance risk with the funder. Contracts that guarantee repayment regardless of sales may be re-characterized as loans by courts.`],
  ['Pricing, remittances and reconciliation', `Example: purchase price $50,000 × factor 1.30 = purchased amount $65,000. The cost of capital is $15,000.

Remittances are commonly collected by daily or weekly ACH debits estimated from average receivables. Reconciliation lets a merchant whose sales decline request an adjustment so that remittances track the agreed specified percentage of actual receivables.

Always present the total cost, the estimated remittance, the estimated term and any fees (origination, ACH, NSF) in writing before the merchant signs.`],
  ['Underwriting and documentation', `Typical underwriting reviews:
• 3–6 months of business bank statements (average daily balance, deposits, NSFs, existing positions).
• Time in business, industry risk, credit profile of the owner.
• Existing MCA positions ("stacking") and their remittances.
• Identity and business verification (Secretary of State filing, EIN letter, voided business check).

Never collect more personal data than underwriting requires. Store documents in Aetherion's encrypted document store, not in email.`],
  ['Compliance and disclosure', `Several states require commercial financing disclosures for MCA offers (for example California, New York, Utah, Virginia, Georgia and others, with differing thresholds and formats). Disclosures can include the total amount of funds provided, total repayment, estimated APR or cost metrics, payment amounts and prepayment terms.

Brokers (ISOs) may need state registration. Avoid misleading statements: an MCA is not a loan, is not government-backed, and approval is never guaranteed. Keep MCA Financing separate from MCA debt-resolution services.

Rules change frequently — confirm current state requirements with counsel before relying on this summary.`],
];

const QUIZ = [
  { id: 'q1', prompt: 'A $40,000 purchase price at a 1.25 factor rate creates a purchased amount of:', options: ['$45,000', '$50,000', '$52,000', '$40,250'], answer: 1 },
  { id: 'q2', prompt: 'The "specified percentage" (holdback) is:', options: ['An interest rate', 'The share of receivables remitted until the purchased amount is delivered', 'The broker commission', 'A late fee'], answer: 1 },
  { id: 'q3', prompt: 'Reconciliation allows a merchant to:', options: ['Skip all payments', 'Adjust remittances to track actual receivables', 'Convert the MCA to a mortgage', 'Cancel without notice'], answer: 1 },
];
const EXAM = [
  ...QUIZ,
  { id: 'e4', prompt: 'Why is an MCA priced with a factor rate rather than an interest rate?', options: ['It is a purchase of future receivables, not a loan', 'Federal law forbids interest', 'Factor rates are always lower', 'It is a government program'], answer: 0 },
  { id: 'e5', prompt: 'Which document is most central to MCA underwriting?', options: ['Business bank statements', 'A personal social media profile', 'A utility coupon', 'The owner\'s diploma'], answer: 0 },
  { id: 'e6', prompt: '"Stacking" refers to:', options: ['Multiple concurrent MCA positions on the same merchant', 'Stacking chairs in the office', 'A type of factor rate', 'A disclosure form'], answer: 0 },
  { id: 'e7', prompt: 'Which statement is compliant to make to a merchant?', options: ['"Approval is guaranteed"', '"This is a government-backed loan"', '"This is a purchase of future receivables; here is the total cost in writing"', '"There are no fees"'], answer: 2 },
  { id: 'e8', prompt: 'Commercial financing disclosure laws:', options: ['Exist only at the federal level', 'Exist in several states and differ by state', 'Do not apply to brokers ever', 'Were repealed everywhere'], answer: 1 },
  { id: 'e9', prompt: 'Purchased amount $78,000 on a $60,000 purchase price means a factor rate of:', options: ['1.18', '1.30', '1.25', '1.45'], answer: 1 },
  { id: 'e10', prompt: 'MCA Financing and MCA debt resolution should be:', options: ['Combined in one offer', 'Kept as separate services', 'Sold by the same script', 'Offered as a bundle'], answer: 1 },
];

export async function seedAcademy(db: Db, tenantId: string, businessId: string | null) {
  if ((await db.query(`SELECT 1 FROM courses WHERE tenant_id = $1 AND title = 'MCA Financing Fundamentals'`, [tenantId])).rowCount) return;
  const c = (await db.query(`INSERT INTO courses (tenant_id, business_id, title, description, certificate_title, status) VALUES ($1,$2,'MCA Financing Fundamentals',$3,'Certified MCA Financing Associate','published') RETURNING id`,
    [tenantId, businessId, 'Starter curriculum: products, pricing, underwriting and compliance. Instructors should review and adapt the content before using certificates externally.'])).rows[0];
  for (const [i, [title, body]] of LESSONS.entries()) await db.query(`INSERT INTO lessons (tenant_id, course_id, position, title, body, min_seconds) VALUES ($1,$2,$3,$4,$5,$6)`, [tenantId, c.id, i + 1, title, body, 60]);
  await db.query(`INSERT INTO assessments (tenant_id, course_id, title, kind, passing_score, max_attempts, questions) VALUES ($1,$2,'Check your understanding','quiz',70,5,$3)`, [tenantId, c.id, JSON.stringify(QUIZ)]);
  await db.query(`INSERT INTO assessments (tenant_id, course_id, title, kind, passing_score, max_attempts, time_limit_minutes, questions) VALUES ($1,$2,'Final examination','exam',80,3,30,$3)`, [tenantId, c.id, JSON.stringify(EXAM)]);
}
