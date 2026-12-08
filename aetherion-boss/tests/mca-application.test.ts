/** MCA Financing — Elite Minds Capital Business Funding Application: the template (every box of the owner's PDF mapped),
 *  the Docs tab choosing it for MCA Financing files, the values it prints, and the super admin's "Used for" tags.
 *  Real PostgreSQL, synthetic TEST data only. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import type pg from 'pg';
import { getCtx, makeUser, ownerClient, publishConfig } from './helpers.js';
import { withTenant } from '../server/src/db/pool.js';
import { installMcaApplication, loadMcaApplicationAssets, MCA_APP_KEY } from '../server/src/modules/agreements/service.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let owner: Agent; let admin: Agent; let campaignId: string;

beforeAll(async () => {
  ctx = await getCtx();
  owner = (await makeUser(ctx.holdingsId, 'super_admin')).agent;
  admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  const c: pg.Client = await ownerClient();
  try {
    let biz = (await c.query(`SELECT id FROM businesses WHERE tenant_id = $1 AND slug = 'mca-financing'`, [ctx.holdingsId])).rows[0];
    if (!biz) biz = (await c.query(`INSERT INTO businesses (tenant_id, name, slug) VALUES ($1, 'MCA Financing', 'mca-financing') RETURNING id`, [ctx.holdingsId])).rows[0];
    let camp = (await c.query(`SELECT id FROM campaigns WHERE tenant_id = $1 AND name = 'Elite Minds Capital'`, [ctx.holdingsId])).rows[0];
    if (!camp) camp = (await c.query(`INSERT INTO campaigns (tenant_id, business_id, name, channel) VALUES ($1, $2, 'Elite Minds Capital', 'outbound') RETURNING id`, [ctx.holdingsId, biz.id])).rows[0];
    campaignId = camp.id;
    await withTenant(ctx.holdingsId, (db) => installMcaApplication(db, ctx.holdingsId, biz.id, null));
  } finally { await c.end(); }
});
afterAll(async () => {
  const c: pg.Client = await ownerClient();
  try { await c.query(`UPDATE config_documents SET status = 'archived' WHERE kind = 'layout' AND key = 'service_info' AND status = 'published' AND tenant_id = $1 AND document::text LIKE '%mca_amount_requested%'`, [ctx.holdingsId]); } finally { await c.end(); }
});
const newLead = async (fileType: string) => {
  const id = (await admin.post('/api/crm/leads').send({ first_name: 'Mca', last_name: `Applicant ${crypto.randomUUID().slice(0, 6)} (TEST)`, email: `mca.${crypto.randomUUID().slice(0, 6)}@example.test` }).expect(201)).body.lead.id as string;
  await admin.patch(`/api/crm/clients/${id}/profile`).send({ file_type: fileType, address_line1: '1 Test St', city: 'Laredo', state: 'TX', postal_code: '78040' }).expect(200);
  return id;
};

describe('MCA Financing — Elite Minds Capital Business Funding Application', () => {
  it('maps every box of the PDF: 59 filled from the CRM, owner 1 signs, owner 2 signs separately', () => {
    const { definition: d } = loadMcaApplicationAssets();
    expect(d.pages).toBe(2);
    expect(d.merge_fields.reduce((s, f) => s + f.placements.length, 0)).toBe(59);
    expect(d.merge_fields.every((f) => !f.required)).toBe(true);                       // no mandatory fields
    expect(d.signature_points.map((s) => [s.id, s.role, s.required])).toEqual([['owner1_signature', 'client', true]]);
    expect(d.not_signed.map((x) => x.id)).toEqual(['owner2_signature']);
    expect(d.merge_fields.find((f) => f.key === 'client_ssn')).toMatchObject({ type: 'ssn', sensitive: true });
  });

  it('the Docs tab uses it for MCA Financing files (and the Service Agreement for student loans); values print as on the form', async () => {
    // the MCA Agreement Info fields (as migration 041 adds them for companies with MCA Financing)
    const cur = (await owner.get('/api/designer/effective/layout/service_info').expect(200)).body.effective ?? { sections: [] };
    const has = (cur.sections ?? []).some((s: any) => s.id === 'mca_funding');
    if (!has) {
      const doc = { sections: [...(cur.sections ?? []), { id: 'mca_funding', title: 'MCA — Revenue and Funding Request', columns: 2, file_types: ['mca_financing'], fields: [
        { key: 'mca_amount_requested', label: 'Amount requested ($)', type: 'currency' }, { key: 'mca_owner1_ownership_pct', label: 'Owner 1 ownership %', type: 'percentage' },
        { key: 'mca_entity_type', label: 'Entity type', type: 'dropdown', options: ['LLC', 'Corporation', 'Partnership', 'Sole proprietor', 'Other'] }] }], list_columns: cur.list_columns ?? [] };
      expect((await publishConfig(owner, 'layout', 'service_info', doc, true)).publish.status).toBe(200);
    }
    const mca = await newLead('mca_financing');
    await admin.put(`/api/crm/clients/${mca}/service-info`).send({ custom: { mca_amount_requested: 25000, mca_owner1_ownership_pct: 51, mca_entity_type: 'Corporation' } }).expect(200);
    const a = (await admin.get(`/api/crm/clients/${mca}/agreement-data`).expect(200)).body;
    expect(a.template.name).toBe('Elite Minds Capital — Business Funding Application');
    const val = (k: string) => a.fields.find((f: any) => f.key === k)?.value;
    expect([val('cf_service_info_mca_amount_requested'), val('cf_service_info_mca_owner1_ownership_pct')]).toEqual(['$25,000.00', '51%']);
    expect([val('mca_entity_corp'), val('mca_entity_llc')]).toEqual(['X', '']);
    expect([val('client_street'), val('client_city'), val('client_state'), val('client_zip')]).toEqual(['1 Test St', 'Laredo', 'TX', '78040']);
    expect(a.missing_required).toEqual([]);
    const sl = await newLead('student_loan');
    expect((await admin.get(`/api/crm/clients/${sl}/agreement-data`).expect(200)).body.template.name).not.toBe('Elite Minds Capital — Business Funding Application');
    // the Elite Minds Capital campaign also picks it, whatever the file type
    const viaCampaign = await newLead('general');
    const c: pg.Client = await ownerClient();
    try { await c.query(`UPDATE leads SET campaign_id = $2 WHERE id = $1`, [viaCampaign, campaignId]); } finally { await c.end(); }
    expect((await admin.get(`/api/crm/clients/${viaCampaign}/agreement-data`).expect(200)).body.template.name).toBe('Elite Minds Capital — Business Funding Application');
  });

  it('Agreement Info ⚙ Customize: sections with "show for" file types, renamed / hidden built-in parts — super admin only', async () => {
    const cur = (await owner.get('/api/designer/effective/layout/service_info').expect(200)).body.effective ?? { sections: [] };
    const doc = { sections: [...(cur.sections ?? []).filter((s: any) => s.id !== 'cosigner_test'), { id: 'cosigner_test', title: 'Co-signer (TEST)', columns: 2, file_types: ['mca_financing', 'debt_settlement'],
      fields: [{ key: 'cosigner_name_test', label: 'Co-signer name', type: 'text' }] }], list_columns: cur.list_columns ?? [] };
    expect((await admin.post('/api/designer/configs').send({ kind: 'layout', key: 'service_info', scope_level: 'tenant', document: doc })).status).toBe(403);
    expect((await publishConfig(owner, 'layout', 'service_info', doc, true)).publish.status).toBe(200);
    const eff = (await admin.get('/api/designer/effective/layout/service_info').expect(200)).body.effective;
    expect(eff.sections.find((s: any) => s.id === 'cosigner_test')).toMatchObject({ title: 'Co-signer (TEST)', file_types: ['mca_financing', 'debt_settlement'] });
    const grid = { columns: [], titles: { sec_s2: 'Federal loans (TEST)', f_alternate_phone: 'Second phone (TEST)' }, options: { hidden_sections: ['references'], hidden_fields: ['fsa_username'], types_s2: ['student_loan'] } };
    expect((await publishConfig(owner, 'grid', 'service_info', grid, true)).publish.status).toBe(200);
    expect((await admin.get('/api/designer/effective/grid/service_info').expect(200)).body.effective).toMatchObject(grid);
    const c: pg.Client = await ownerClient();
    try { await c.query(`UPDATE config_documents SET status = 'archived' WHERE kind = 'grid' AND key = 'service_info' AND status = 'published' AND tenant_id = $1`, [ctx.holdingsId]); } finally { await c.end(); }
  });

  it('only the super admin changes what a template is used for', async () => {
    const t = (await owner.get('/api/agreements/templates').expect(200)).body.find((x: any) => x.key === MCA_APP_KEY && x.status === 'approved');
    expect(t).toMatchObject({ file_types: ['mca_financing'] });
    expect(t.campaign_ids).toContain(campaignId);
    expect((await admin.put(`/api/agreements/templates/${t.id}/usage`).send({ file_types: [], campaign_ids: [] })).status).toBe(403);
    expect((await owner.put(`/api/agreements/templates/${t.id}/usage`).send({ file_types: ['mca_financing', 'mca_debt_resolution'], campaign_ids: [campaignId] }).expect(200)).body.file_types).toEqual(['mca_financing', 'mca_debt_resolution']);
    await owner.put(`/api/agreements/templates/${t.id}/usage`).send({ file_types: ['nope'], campaign_ids: [] }).expect(400);
    await owner.put(`/api/agreements/templates/${t.id}/usage`).send({ file_types: ['mca_financing'], campaign_ids: [campaignId] }).expect(200);
  });
});
