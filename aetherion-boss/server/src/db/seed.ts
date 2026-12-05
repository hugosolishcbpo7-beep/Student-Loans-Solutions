/**
 * Initial platform setup. Creates structure only — no customers, leads or transactions are fabricated.
 *  - Platform owner account (Phoenix) with a generated password written to .secrets/initial-owner.txt (mode 600)
 *  - Tenant "Solis Holdings" with the owner's business workspaces
 *  - Tenant "Demo External Tenant" (is_demo = true, clearly labelled) used to demonstrate isolation
 *  - Sun Studio swarm definitions and the published platform configuration defaults
 */
import fs from 'node:fs';
import path from 'node:path';
import { withPlatform } from './pool.js';
import { migrate } from './migrate.js';
import { ensurePlatform, bootstrapTenant } from './bootstrap.js';
import { hashPassword } from '../auth/service.js';
import { randomToken } from '../sentinel/crypto.js';
import { ROOT } from '../config.js';
import { importTemplate, loadSlfTemplateAssets } from '../modules/agreements/service.js';
import { seedAcademy } from './academy-seed.js';

const BUSINESSES = [
  ['student-loans-solutions', 'Student Loans Solutions', 'student_loans', 'Independent document-preparation and consulting service. Not affiliated with the U.S. Department of Education or any loan servicer.'],
  ['mca-financing', 'MCA Financing', 'mca_financing', 'Merchant cash advance financing. Separate from MCA debt resolution.'],
  ['mca-academy', 'MCA Financing Academy', 'education', null],
  ['bpo-operations', 'BPO Operations', 'bpo', null],
  ['los-cabos-tours', 'Los Cabos Tours', 'tourism', null],
  ['automotive-services', 'Automotive Services', 'automotive', null],
  ['debt-validation', 'Credit-Card Debt Validation', 'debt_validation', null],
  ['medical-bill-services', 'Medical Bill Services', 'medical_billing', null],
  ['software', 'Software Sales & Development', 'software', null],
];

export async function seed(opts: { ownerEmail?: string; ownerPassword?: string; quiet?: boolean } = {}) {
  await migrate(() => {});
  return withPlatform(async (db) => {
    await ensurePlatform(db);
    const existing = (await db.query(`SELECT id FROM users WHERE tenant_id IS NULL LIMIT 1`)).rows[0];
    let ownerPassword: string | null = null;
    if (!existing) {
      ownerPassword = opts.ownerPassword ?? randomToken(15);
      const u = (await db.query(`INSERT INTO users (tenant_id, email, phone, display_name, password_hash) VALUES (NULL,$1,NULL,'Phoenix',$2) RETURNING id`,
        [opts.ownerEmail ?? 'phoenix@aetherion.local', await hashPassword(ownerPassword)])).rows[0];
      const role = (await db.query(`SELECT id FROM roles WHERE tenant_id IS NULL AND key = 'platform_owner'`)).rows[0];
      await db.query(`INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2)`, [u.id, role.id]);
    }
    let holdings = (await db.query(`SELECT id FROM tenants WHERE slug = 'solis-holdings'`)).rows[0];
    if (!holdings) {
      holdings = (await db.query(`INSERT INTO tenants (slug, name) VALUES ('solis-holdings','Solis Holdings') RETURNING id`)).rows[0];
      await bootstrapTenant(db, holdings.id, 'admin@solis-holdings.local', 'Solis Holdings Admin', await hashPassword(randomToken(24)));
      for (const [slug, name, vertical, disc] of BUSINESSES) {
        await db.query(`INSERT INTO businesses (tenant_id, slug, name, vertical, disclosures) VALUES ($1,$2,$3,$4,$5)`, [holdings.id, slug, name, vertical, disc]);
      }
    }
    let demo = (await db.query(`SELECT id FROM tenants WHERE slug = 'demo-external'`)).rows[0];
    if (!demo) {
      demo = (await db.query(`INSERT INTO tenants (slug, name, is_demo) VALUES ('demo-external','Demo External Tenant', true) RETURNING id`)).rows[0];
      await bootstrapTenant(db, demo.id, 'admin@demo-external.local', 'Demo Admin', await hashPassword(randomToken(24)));
      await db.query(`INSERT INTO businesses (tenant_id, slug, name, vertical) VALUES ($1,'demo-business','Demo Business (DEMO)','demo')`, [demo.id]);
    }
    // Platform defaults (published v1): branding, navigation and 3D scene
    const defaults: [string, string, unknown][] = [
      ['branding', 'default', { product_name: 'Aetherion BOSS', tagline: 'Business Operating System · Sun Studio', colors: { gold: '#d4a73a', blue: '#1f6bff', cyan: '#28e0ff', navy: '#0a1430', background: '#03060f' }, font_display: 'Cinzel', animation_intensity: 0.8 }],
      ['scene', 'command_center', { globe: { color: '#c9a043', metalness: 1, roughness: 0.28 }, rotation_speed: 0.06, show_labels: true, node_scale: 1,
        rings: [{ radius: 1.45, tilt_deg: 18, speed: 0.25, color: '#d4a73a' }, { radius: 1.75, tilt_deg: -32, speed: -0.16, color: '#28e0ff' }, { radius: 2.1, tilt_deg: 62, speed: 0.1, color: '#1f6bff' }] }],
    ];
    for (const [kind, key, doc] of defaults) {
      await db.query(`INSERT INTO config_documents (tenant_id, scope_level, kind, key, version, status, document, note, published_at)
                      VALUES (NULL,'platform',$1,$2,1,'published',$3,'platform default', now()) ON CONFLICT DO NOTHING`, [kind, key, JSON.stringify(doc)]);
    }
    // Student Loan Solutions Service Agreement (owner-supplied PDF) → Agreement Center of the Student Loans Solutions workspace
    const slf = (await db.query(`SELECT id FROM businesses WHERE tenant_id = $1 AND slug = 'student-loans-solutions'`, [holdings.id])).rows[0];
    const hasTpl = (await db.query(`SELECT 1 FROM agreement_templates WHERE tenant_id = $1 AND key = 'slf_service_agreement'`, [holdings.id])).rowCount;
    if (slf && !hasTpl) {
      const owner = (await db.query(`SELECT id FROM users WHERE tenant_id IS NULL ORDER BY created_at LIMIT 1`)).rows[0];
      const a = loadSlfTemplateAssets();
      await importTemplate(db, holdings.id, { key: 'slf_service_agreement', name: 'Student Loan Solutions — Service Agreement Packet', business_id: slf.id, pdf: a.pdf, definition: a.definition, disclosures: a.disclosures, userId: owner?.id ?? null, approve: true });
    }
    const mca = (await db.query(`SELECT id FROM businesses WHERE tenant_id = $1 AND slug = 'mca-academy'`, [holdings.id])).rows[0];
    await seedAcademy(db, holdings.id, mca?.id ?? null);
    // Application forms (case types). Idempotent; never overwrites a type an administrator has changed.
    const bid = async (slug: string) => (await db.query(`SELECT id FROM businesses WHERE tenant_id = $1 AND slug = $2`, [holdings.id, slug])).rows[0]?.id ?? null;
    const CASE_TYPES = [
      { key: 'student_loan_application', name: 'Student Loan Application', prefix: 'SLA', business: 'student-loans-solutions', fields: [
        { key: 'servicer', label: 'Current loan servicer', type: 'text', required: true },
        { key: 'federal_balance', label: 'Total federal loan balance (USD)', type: 'money', required: true },
        { key: 'loan_types', label: 'Federal loan types', type: 'select', required: true, options: ['Direct', 'FFEL', 'Perkins', 'Mixed', 'Not sure'] },
        { key: 'employer_type', label: 'Employer type', type: 'select', required: true, options: ['Government', 'Nonprofit 501(c)(3)', 'Private sector', 'Self-employed', 'Not employed'] },
        { key: 'household_size', label: 'Household size', type: 'number', required: true },
        { key: 'annual_agi', label: 'Adjusted gross income (USD)', type: 'money', required: true },
        { key: 'repayment_plan', label: 'Current repayment plan', type: 'select', required: false, options: ['Standard', 'Income-driven', 'Graduated', 'Extended', 'In forbearance or deferment', 'Not sure'] },
        { key: 'pslf_interest', label: 'Interested in Public Service Loan Forgiveness review', type: 'boolean', required: false },
        { key: 'notes', label: 'Client notes', type: 'text', required: false } ] },
      { key: 'mca_financing_application', name: 'MCA Financing Application', prefix: 'MCA', business: 'mca-financing', fields: [
        { key: 'legal_business_name', label: 'Legal business name', type: 'text', required: true },
        { key: 'industry', label: 'Industry', type: 'text', required: true },
        { key: 'months_in_business', label: 'Months in business', type: 'number', required: true },
        { key: 'avg_monthly_revenue', label: 'Average monthly revenue (USD)', type: 'money', required: true },
        { key: 'amount_requested', label: 'Amount requested (USD)', type: 'money', required: true },
        { key: 'use_of_funds', label: 'Use of funds', type: 'select', required: true, options: ['Inventory', 'Payroll', 'Equipment', 'Expansion', 'Working capital', 'Other'] },
        { key: 'existing_advances', label: 'Existing advances outstanding', type: 'boolean', required: false } ] },
    ];
    for (const t of CASE_TYPES) await db.query(`INSERT INTO case_types (tenant_id, business_id, key, name, prefix, fields) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, key) DO NOTHING`,
      [holdings.id, await bid(t.business), t.key, t.name, t.prefix, JSON.stringify(t.fields)]);
    if (ownerPassword && !opts.quiet) {
      fs.mkdirSync(path.join(ROOT, '.secrets'), { recursive: true, mode: 0o700 });
      const f = path.join(ROOT, '.secrets/initial-owner.txt');
      fs.writeFileSync(f, `Aetherion platform owner\nemail: ${opts.ownerEmail ?? 'phoenix@aetherion.local'}\npassword: ${ownerPassword}\nChange this password after first login.\n`, { mode: 0o600 });
      console.log(`Platform owner created. Credentials written to ${f}`);
    }
    return { holdingsId: holdings.id as string, demoId: demo.id as string };
  });
}

if (process.argv[1]?.endsWith('seed.ts')) seed().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
