/** The current Student Loans Solutions Service Agreement replaces older versions: only one version can start new agreements,
 *  and old versions are removed ("take the old one out, delete it") unless an agreement was already created from them.
 *  Real PostgreSQL, real encrypted document storage; no mocks of application code. */
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { getCtx, makeUser } from './helpers.js';
import { withTenant } from '../server/src/db/pool.js';
import { config } from '../server/src/config.js';
import { importTemplate, installSlfTemplate, loadSlfTemplateAssets, SLF_TEMPLATE_KEY, SLF_TEMPLATE_NAME } from '../server/src/modules/agreements/service.js';
import { purgeStoredFile } from '../server/src/modules/documents/store.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent;
const current = crypto.createHash('sha256').update(fs.readFileSync(path.join(process.cwd(), 'server/assets/templates/student-loans-solutions-service-agreement-v3.pdf'))).digest('hex');

beforeAll(async () => { ctx = await getCtx(); admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent; });

describe('Service agreement version', () => {
  it('the installed agreement is the owner\'s updated Student Loans Solutions PDF', async () => {
    expect(current).toBe('9f1391386aa5bdbb7dd5c516f54a111534ecf142494a96b7bb0bde329a04f201');
    const tpl = (await admin.get('/api/agreements/templates').expect(200)).body.find((t: any) => t.key === SLF_TEMPLATE_KEY);
    expect(tpl).toMatchObject({ status: 'approved', name: SLF_TEMPLATE_NAME, source_sha256: current, business_name: 'Student Loans Solutions' });
    expect(tpl.name).toBe('Student Loans Solutions — Service Agreement Packet');
    expect(tpl.disclosures[0]).toMatch(/^Student Loans Solutions is a private company/);
    const def = loadSlfTemplateAssets().definition;
    expect(def.pages).toBe(24);
    expect(def.merge_fields.find((f) => f.key === 'representative_name')!.placements).toEqual([{ page: 2, x: 262, y: 465.2 }]);
  });

  it('installing removes old versions (with their PDF) unless an agreement was created from them; those stay retired; reinstalling changes nothing', async () => {
    const a = loadSlfTemplateAssets();
    const biz = (await admin.get('/api/tenant/structure').expect(200)).body.businesses.find((b: any) => b.name === 'Student Loans Solutions');
    const blank = async () => { const d = await PDFDocument.create(); d.addPage([612, 792]); d.setTitle(crypto.randomUUID()); return Buffer.from(await d.save()); };
    // two older versions approved before the switch: one never used, one an agreement was already created from
    const unused = await withTenant(ctx.holdingsId, async (db) => importTemplate(db, ctx.holdingsId, { key: SLF_TEMPLATE_KEY, name: 'Student Loan Solutions — old', business_id: biz.id, pdf: await blank(), definition: a.definition, disclosures: a.disclosures, approve: true }));
    const used = await withTenant(ctx.holdingsId, async (db) => {
      const t = await importTemplate(db, ctx.holdingsId, { key: SLF_TEMPLATE_KEY, name: 'Student Loan Solutions — old (sent)', business_id: biz.id, pdf: await blank(), definition: a.definition, disclosures: a.disclosures, approve: true });
      await db.query(`INSERT INTO agreement_packets (tenant_id, template_id, title, values_enc, values_masked, snapshot_sha256) VALUES ($1,$2,'Sent with the old version (TEST)','x','{}','x')`, [ctx.holdingsId, t.id]);
      return t;
    });
    const unusedDoc = await withTenant(ctx.holdingsId, async (db) => (await db.query(`SELECT storage_ref FROM documents WHERE id = $1`, [unused.source_document_id])).rows[0].storage_ref);
    expect(fs.existsSync(path.join(config.STORAGE_DIR, unusedDoc))).toBe(true);

    const r = await withTenant(ctx.holdingsId, (db) => installSlfTemplate(db, ctx.holdingsId, biz.id, null));
    r.removed_files.forEach(purgeStoredFile);
    expect(r.template.source_sha256).toBe(current);
    expect(r.deleted_versions).toContain(unused.version);
    expect(r.retired_versions).toContain(used.version);
    // the unused version and its stored PDF are gone; the used one remains, retired
    const rows = await withTenant(ctx.holdingsId, async (db) => (await db.query(`SELECT id, status FROM agreement_templates WHERE id = ANY($1::uuid[])`, [[unused.id, used.id]])).rows);
    expect(rows).toEqual([{ id: used.id, status: 'retired' }]);
    expect(await withTenant(ctx.holdingsId, async (db) => (await db.query(`SELECT count(*)::int n FROM documents WHERE id = $1`, [unused.source_document_id])).rows[0].n)).toBe(0);
    expect(fs.existsSync(path.join(config.STORAGE_DIR, unusedDoc))).toBe(false);

    const list = (await admin.get('/api/agreements/templates').expect(200)).body.filter((t: any) => t.key === SLF_TEMPLATE_KEY);
    expect(list.filter((t: any) => t.status === 'approved').map((t: any) => t.source_sha256)).toEqual([current]);
    expect(list[0].source_sha256).toBe(current);
    const lead = (await admin.post('/api/crm/leads').send({ first_name: 'Retired', last_name: 'Template (TEST)', email: `retired.${crypto.randomUUID().slice(0, 6)}@example.test` }).expect(201)).body.lead;
    expect((await admin.post('/api/agreements/packets').send({ template_id: used.id, lead_id: lead.id, values: {}, client: { name: 'Retired Template (TEST)', email: lead.email } }).expect(409)).body.error.code).toBe('template_not_approved');
    expect((await admin.post('/api/agreements/packets').send({ template_id: unused.id, lead_id: lead.id, values: {}, client: { name: 'Retired Template (TEST)', email: lead.email } }).expect(404)).body.error.code).toBe('not_found');
    // the database itself refuses to change or delete an approved version
    await expect(withTenant(ctx.holdingsId, (db) => db.query(`UPDATE agreement_templates SET definition = '{}' WHERE id = $1`, [r.template.id]))).rejects.toThrow(/cannot be changed/);
    const again = await withTenant(ctx.holdingsId, (db) => installSlfTemplate(db, ctx.holdingsId, biz.id, null));
    expect(again).toMatchObject({ installed: false, deleted_versions: [], removed_files: [] });
    expect(again.retired_versions).toContain(used.version);
  });
});
