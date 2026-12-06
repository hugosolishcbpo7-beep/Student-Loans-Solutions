/** Customization of built-in modules (System Designer §8): custom fields + layouts on leads/accounts, and sidebar tabs.
 *  Real PostgreSQL through the real API; no mocks of application code. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { getCtx, makeUser, publishConfig, ownerClient } from './helpers.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent; let staff: Agent;
const tag = () => Math.random().toString(36).slice(2, 8);

const layout = {
  sections: [
    { id: 'hardship', title: 'Hardship information', columns: 2, fields: [
      { key: 'monthly_income', label: 'Monthly income', type: 'currency', required: true, min: 0 },
      { key: 'household_size', label: 'Household size', type: 'number', min: 1, max: 20 },
      { key: 'per_person', label: 'Income per person', type: 'formula', formula: 'monthly_income / household_size' },
      { key: 'hardship_reason', label: 'Hardship reason', type: 'dropdown', options: ['Job loss', 'Medical', 'Divorce', 'Other'] },
    ] },
    { id: 'employer', title: 'Employer information', columns: 1, fields: [
      { key: 'employer_name', label: 'Employer', type: 'text', max_length: 120 },
      { key: 'work_email', label: 'Work email', type: 'email' },
    ] },
  ],
  list_columns: ['monthly_income', 'hardship_reason'],
};

beforeAll(async () => {
  ctx = await getCtx();
  admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  staff = (await makeUser(ctx.holdingsId, 'staff')).agent;
});
// Leave the shared test tenant without a lead/account layout or tabs so other test files are unaffected.
afterAll(async () => {
  const c = await ownerClient();
  try { await c.query(`UPDATE config_documents SET status = 'archived' WHERE kind IN ('layout','tabs') AND status = 'published' AND tenant_id = $1`, [ctx.holdingsId]); } finally { await c.end(); }
});

describe('Custom fields on built-in modules', () => {
  it('publishes a lead layout; layouts are tenant-wide and only for customizable modules', async () => {
    expect((await admin.post('/api/designer/configs').send({ kind: 'layout', key: 'leads', scope_level: 'role', scope_id: crypto.randomUUID(), document: layout })).status).toBe(400);
    const bad = await publishConfig(admin, 'layout', 'invoices', layout);
    expect(bad.publish.status).toBe(422);
    const { publish } = await publishConfig(admin, 'layout', 'leads', layout);
    expect(publish.status).toBe(200);
    expect((await staff.post('/api/designer/configs').send({ kind: 'layout', key: 'leads', scope_level: 'tenant', document: layout })).status).toBe(403);
    // every CRM user can read the field definitions needed to render forms
    const eff = await staff.get('/api/designer/effective/layout/leads').expect(200);
    expect(eff.body.effective.sections.map((s: any) => s.id)).toEqual(['hardship', 'employer']);
  });

  it('validates custom fields on lead create: unknown keys, required, types, options; computes formulas', async () => {
    const base = { first_name: 'Layout', last_name: `Test ${tag()}` };
    const unknown = await admin.post('/api/crm/leads').send({ ...base, custom: { monthly_income: 100, shoe_size: 9 } }).expect(400);
    expect(unknown.body.error.details).toEqual({ shoe_size: 'not a field in the published layout' });
    const missing = await admin.post('/api/crm/leads').send({ ...base, custom: { household_size: 2 } }).expect(400);
    expect(missing.body.error.details.monthly_income).toBe('required');
    const wrong = await admin.post('/api/crm/leads').send({ ...base, custom: { monthly_income: 'lots', hardship_reason: 'Bored', household_size: 50, work_email: 'nope' } }).expect(400);
    expect(wrong.body.error.details).toMatchObject({ monthly_income: 'must be a number', hardship_reason: 'not an allowed option', household_size: 'must be ≤ 20', work_email: 'invalid email' });
    const ok = await admin.post('/api/crm/leads').send({ ...base, custom: { monthly_income: '3000', household_size: 3, hardship_reason: 'Medical' } }).expect(201);
    expect(ok.body.lead.custom).toEqual({ monthly_income: 3000, household_size: 3, hardship_reason: 'Medical', per_person: 1000 });
  });

  it('edits merge with stored values, keep required fields required, and never drop values of fields outside the layout', async () => {
    const l = (await admin.post('/api/crm/leads').send({ first_name: 'Merge', last_name: tag(), custom: { monthly_income: 1200 } }).expect(201)).body.lead;
    // a value written by another channel (e.g. website intake) for a key that is not in the layout
    const c = await ownerClient();
    try { await c.query(`UPDATE leads SET custom = custom || '{"intake_note":"from website"}' WHERE id = $1`, [l.id]); } finally { await c.end(); }
    const u = (await admin.patch(`/api/crm/leads/${l.id}`).send({ custom: { employer_name: 'Acme (TEST)', household_size: 2 } }).expect(200)).body;
    expect(u.custom).toEqual({ monthly_income: 1200, employer_name: 'Acme (TEST)', household_size: 2, per_person: 600, intake_note: 'from website' });
    const cleared = await admin.patch(`/api/crm/leads/${l.id}`).send({ custom: { monthly_income: '' } }).expect(400);
    expect(cleared.body.error.details.monthly_income).toBe('required');
    // edits that do not touch custom fields are unaffected
    await admin.patch(`/api/crm/leads/${l.id}`).send({ status: 'contacted' }).expect(200);
  });

  it('publishing a layout that removes a field with data needs acknowledgement; type changes are blocked', async () => {
    const without = structuredClone(layout); without.sections[1].fields = without.sections[1].fields.filter((f) => f.key !== 'employer_name');
    const r = await publishConfig(admin, 'layout', 'leads', without);
    expect(r.publish.status).toBe(409);
    expect(r.publish.body.error.details.warnings.join(' ')).toMatch(/employer_name.*keep their stored value/);
    const retyped = structuredClone(layout); (retyped.sections[0].fields[1] as any).type = 'text';
    const t = await publishConfig(admin, 'layout', 'leads', retyped);
    expect(t.publish.status).toBe(422);
    expect(t.publish.body.error.details.problems.join(' ')).toMatch(/household_size.*type change/);
  });

  it('works for accounts too', async () => {
    await publishConfig(admin, 'layout', 'accounts', { sections: [{ id: 'profile', title: 'Profile', fields: [{ key: 'employees', label: 'Employees', type: 'number', min: 0 }, { key: 'tier', label: 'Tier', type: 'dropdown', options: ['Gold', 'Silver'] }] }] });
    const a = (await admin.post('/api/crm/accounts').send({ name: `Custom Acct ${tag()} (TEST)`, custom: { employees: '25', tier: 'Gold' } }).expect(201)).body;
    expect(a.custom).toEqual({ employees: 25, tier: 'Gold' });
    expect((await admin.patch(`/api/crm/accounts/${a.id}`).send({ custom: { tier: 'Bronze' } }).expect(400)).body.error.details.tier).toBe('not an allowed option');
    expect((await admin.patch(`/api/crm/accounts/${a.id}`).send({ custom: { tier: 'Silver' } }).expect(200)).body.custom).toEqual({ employees: 25, tier: 'Silver' });
  });
});

describe('Sidebar tabs', () => {
  it('tenant layer renames/reorders; a role layer hides a tab for that role only; the designer tab cannot be hidden', async () => {
    expect((await admin.post('/api/designer/configs').send({ kind: 'tabs', key: 'main', scope_level: 'tenant', document: { items: [{ path: '/designer', hidden: true }] } })).status).toBe(400);
    const tenant = await publishConfig(admin, 'tabs', 'main', { items: [{ path: '/crm', label: 'Contacts', order: 1 }, { path: '/marketing', label: 'Campaigns', group: 'Growth' }] });
    expect(tenant.publish.status).toBe(200);
    const c = await ownerClient();
    let staffRole: string;
    try { staffRole = (await c.query(`SELECT id FROM roles WHERE tenant_id = $1 AND key = 'staff'`, [ctx.holdingsId])).rows[0].id; } finally { await c.end(); }
    const d = await admin.post('/api/designer/configs').send({ kind: 'tabs', key: 'main', scope_level: 'role', scope_id: staffRole, document: { items: [{ path: '/marketing', hidden: true }] } }).expect(201);
    await admin.post(`/api/designer/configs/${d.body.id}/publish`).send({}).expect(200);
    const forStaff = (await staff.get('/api/designer/effective/tabs/main').expect(200)).body.effective.items;
    expect(forStaff).toEqual(expect.arrayContaining([{ path: '/crm', label: 'Contacts', order: 1 }, { path: '/marketing', label: 'Campaigns', group: 'Growth', hidden: true }]));
    const forAdmin = (await admin.get('/api/designer/effective/tabs/main').expect(200)).body.effective.items;
    expect(forAdmin.find((i: any) => i.path === '/marketing').hidden).toBeUndefined();
    // hiding a tab is presentation only: the staff user's permissions are unchanged
    await staff.get('/api/marketing/campaigns').expect(200);
  });
});
