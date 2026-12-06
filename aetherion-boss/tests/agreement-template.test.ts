/** The current Student Loans Solutions Service Agreement replaces older versions: only one version can start new agreements.
 *  Real PostgreSQL, real encrypted document storage; no mocks of application code. */
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { getCtx, makeUser } from './helpers.js';
import { withTenant } from '../server/src/db/pool.js';
import { importTemplate, installSlfTemplate, loadSlfTemplateAssets, SLF_TEMPLATE_KEY, SLF_TEMPLATE_NAME } from '../server/src/modules/agreements/service.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent;
const current = crypto.createHash('sha256').update(fs.readFileSync(path.join(process.cwd(), 'server/assets/templates/student-loans-solutions-service-agreement-v2.pdf'))).digest('hex');

beforeAll(async () => { ctx = await getCtx(); admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent; });

describe('Service agreement version', () => {
  it('the installed agreement is the new Student Loans Solutions PDF', async () => {
    const tpl = (await admin.get('/api/agreements/templates').expect(200)).body.find((t: any) => t.key === SLF_TEMPLATE_KEY);
    expect(tpl).toMatchObject({ status: 'approved', name: SLF_TEMPLATE_NAME, source_sha256: current, business_name: 'Student Loans Solutions' });
    expect(tpl.name).toBe('Student Loans Solutions — Service Agreement Packet');
    expect(tpl.disclosures[0]).toMatch(/^Student Loans Solutions is a private company/);
  });

  it('installing retires every other version; a retired version cannot start a new agreement; reinstalling changes nothing', async () => {
    // an older/different version of the same agreement (a stand-in PDF) that was approved before the switch
    const old = await PDFDocument.create(); old.addPage([612, 792]);
    const a = loadSlfTemplateAssets();
    const biz = (await admin.get('/api/tenant/structure').expect(200)).body.businesses.find((b: any) => b.name === 'Student Loans Solutions');
    const oldPdf = Buffer.from(await old.save());
    const stale = await withTenant(ctx.holdingsId, (db) => importTemplate(db, ctx.holdingsId, { key: SLF_TEMPLATE_KEY, name: 'Student Loan Solutions — old', business_id: biz.id, pdf: oldPdf, definition: a.definition, disclosures: a.disclosures, approve: true }));
    const r = await withTenant(ctx.holdingsId, (db) => installSlfTemplate(db, ctx.holdingsId, biz.id, null));
    expect(r.installed).toBe(false);
    expect(r.template.source_sha256).toBe(current);
    expect(r.retired_versions).toContain(stale.version);
    const list = (await admin.get('/api/agreements/templates').expect(200)).body.filter((t: any) => t.key === SLF_TEMPLATE_KEY);
    expect(list.filter((t: any) => t.status === 'approved').map((t: any) => t.source_sha256)).toEqual([current]);
    expect(list[0].source_sha256).toBe(current);                       // the usable version is listed first
    const lead = (await admin.post('/api/crm/leads').send({ first_name: 'Retired', last_name: 'Template (TEST)', email: `retired.${crypto.randomUUID().slice(0, 6)}@example.test` }).expect(201)).body.lead;
    const refused = await admin.post('/api/agreements/packets').send({ template_id: stale.id, lead_id: lead.id, values: {}, client: { name: 'Retired Template (TEST)', email: lead.email } }).expect(409);
    expect(refused.body.error.code).toBe('template_not_approved');
    const again = await withTenant(ctx.holdingsId, (db) => installSlfTemplate(db, ctx.holdingsId, biz.id, null));
    expect(again).toMatchObject({ installed: false, retired_versions: [] });
  });
});
