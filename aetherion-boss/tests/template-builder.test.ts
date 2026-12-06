/** Agreement template builder: upload a PDF, place CRM fields and signatures, approve, use it from the client's Docs tab,
 *  version it, retire and delete. Real PostgreSQL and encrypted storage; synthetic TEST data only. */
import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { getCtx, makeUser } from './helpers.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let admin: Agent; let agent: Agent;
const pdf = async (pages: number) => { const d = await PDFDocument.create(); for (let i = 0; i < pages; i++) d.addPage([612, 792]); d.setTitle(`Contrato ${crypto.randomUUID()}`); return Buffer.from(await d.save()).toString('base64'); };

beforeAll(async () => {
  const ctx = await getCtx();
  admin = (await makeUser(ctx.holdingsId, 'super_admin')).agent;
  agent = (await makeUser(ctx.holdingsId, 'manager')).agent;   // can send agreements, cannot build templates
});

describe('Customizing is for the super admin only', () => {
  it('a tenant administrator can no longer edit templates, custom fields or System Designer, nor grant those rights', async () => {
    const ctx = await getCtx();
    const tadmin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
    const perms: string[] = (await tadmin.get('/api/auth/me').expect(200)).body.permissions;
    for (const p of ['designer.write', 'designer.publish', 'agreements.template']) expect(perms).not.toContain(p);
    expect(perms).toContain('agreements.send');   // still sends agreements and runs the business
    await tadmin.post('/api/agreements/templates').send({ name: 'Not allowed (TEST)', pdf_base64: await pdf(1) }).expect(403);
    await tadmin.post('/api/agreements/field-catalog/custom').send({ label: 'Not allowed (TEST)', type: 'text' }).expect(403);
    expect((await tadmin.post('/api/tenant/roles').send({ key: 'sneaky_builder', name: 'Sneaky', permissions: ['agreements.template'] }).expect(400)).body.error.code).toBe('invalid_permissions');
    // …nor create a user with a more powerful role (the owner's super-admin role holds '*')
    await getCtx(); await makeUser(ctx.holdingsId, 'super_admin');   // ensures the stand-in super-admin role exists in this tenant
    expect((await tadmin.post('/api/tenant/users').send({ email: `sneaky.${crypto.randomUUID().slice(0, 6)}@example.test`, display_name: 'Sneaky (TEST)', password: 'Sneaky-Password-12345!', role_key: 'super_admin' }).expect(403)).body.error.code).toBe('privilege_escalation');
  });
});

describe('Agreement template builder', () => {
  it('the super admin changes the document’s own wording with "Edit printed text" (saved with the template, checked against the page)', async () => {
    const t = (await admin.post('/api/agreements/templates').send({ name: `Wording ${crypto.randomUUID().slice(0, 6)} (TEST)`, pdf_base64: await pdf(1) }).expect(201)).body;
    const base = { merge_fields: [], signature_points: [{ id: 'c1', role: 'client', required: true, title: 'Client', signature_at: { page: 1, x: 100, y: 100 }, date_at: null }], draft_schedule: [] };
    const bad = await admin.put(`/api/agreements/templates/${t.id}`).send({ definition: { ...base, text_edits: [{ id: 'text_1', page: 3, x: 10, y: 10, w: 50, size: 11, style: 'bold-italic', text: 'Address:' }] } });
    expect(bad.status).toBe(400); expect(bad.body.error.details['text_1.text']).toMatch(/page 3 does not exist/);
    const ok = (await admin.put(`/api/agreements/templates/${t.id}`).send({ definition: { ...base, text_edits: [{ id: 'text_1', page: 1, x: 306.5, y: 258.2, w: 92.4, size: 10.97, style: 'bold-italic', text: 'Address:' }] } }).expect(200)).body;
    expect(ok.definition.text_edits).toEqual([{ id: 'text_1', page: 1, x: 306.5, y: 258.2, w: 92.4, size: 10.97, style: 'bold-italic', text: 'Address:' }]);
    await agent.put(`/api/agreements/templates/${t.id}`).send({ definition: { ...base, text_edits: [] } }).expect(403);   // only the super admin customizes
  });

  it('uploads a Spanish agreement, places CRM fields and signatures, approves it and sends it from the Docs tab', async () => {
    const catalog = (await admin.get('/api/agreements/field-catalog').expect(200)).body;
    expect(catalog.find((f: any) => f.key === 'client_ssn')).toMatchObject({ sensitive: true });
    expect(catalog.find((f: any) => f.key === 'card_number')).toMatchObject({ sensitive: true, group: 'Payment card' });
    expect(catalog.find((f: any) => f.key === 'spouse_agi')).toBeTruthy();

    expect((await admin.post('/api/agreements/templates').send({ name: 'Not a PDF (TEST)', pdf_base64: Buffer.from('hello').toString('base64') }).expect(400)).body.error.message).toMatch(/not a PDF/);
    expect((await agent.post('/api/agreements/templates').send({ name: 'x (TEST)', pdf_base64: await pdf(1) })).status).toBe(403);
    const name = `Contrato de Servicios ${crypto.randomUUID().slice(0, 6)} (TEST)`;
    const t = (await admin.post('/api/agreements/templates').send({ name, language: 'es', pdf_base64: await pdf(2) }).expect(201)).body;
    expect(t).toMatchObject({ status: 'draft', language: 'es', origin: 'builder', version: 1 });
    expect(t.definition).toMatchObject({ pages: 2, merge_fields: [], signature_points: [] });

    // only CRM fields, only on real pages
    const sig = { id: 'client_sig_1', role: 'client', required: true, title: 'Firma del cliente', signature_at: { page: 2, x: 100, y: 120 }, date_at: { page: 2, x: 400, y: 120 } };
    const bad = await admin.put(`/api/agreements/templates/${t.id}`).send({ definition: { merge_fields: [{ key: 'favourite_colour', label: 'x', required: false, placements: [{ page: 1, x: 10, y: 10 }] },
      { key: 'client_full_name', label: 'Nombre', required: true, placements: [{ page: 3, x: 10, y: 10 }] }], signature_points: [sig], draft_schedule: [] } }).expect(400);
    expect(Object.keys(bad.body.error.details).sort()).toEqual(['client_full_name[1]', 'favourite_colour']);
    expect((await admin.post(`/api/agreements/templates/${t.id}/approve`).send({}).expect(422)).body.error.code).toBe('no_client_signature');
    const saved = (await admin.put(`/api/agreements/templates/${t.id}`).send({ disclosures: ['Student Loans Solutions es una empresa privada (TEST).'], definition: {
      merge_fields: [{ key: 'client_full_name', label: 'Nombre del cliente', required: true, placements: [{ page: 1, x: 120, y: 700 }, { page: 2, x: 120, y: 150 }] },
        { key: 'client_ssn', label: 'SSN', required: false, placements: [{ page: 1, x: 120, y: 680 }] }],
      signature_points: [sig], draft_schedule: [{ n: 1, date_at: { page: 1, x: 100, y: 300 }, amount_at: { page: 1, x: 300, y: 300 } }] } }).expect(200)).body;
    expect(saved.definition.merge_fields.find((f: any) => f.key === 'client_ssn')).toMatchObject({ type: 'ssn', sensitive: true });   // type & sensitivity come from the CRM catalog
    const preview = await admin.post(`/api/agreements/templates/${t.id}/preview.pdf`).send({}).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (c: Buffer) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); }).expect(200);
    expect((preview.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    const approved = (await admin.post(`/api/agreements/templates/${t.id}/approve`).send({}).expect(200)).body;
    expect(approved.status).toBe('approved');
    expect((await admin.put(`/api/agreements/templates/${t.id}`).send({ definition: saved.definition }).expect(409)).body.error.code).toBe('template_frozen');

    // the client's Docs tab: choose it, generate from the CRM
    const lead = (await admin.post('/api/crm/leads').send({ first_name: 'Ana', last_name: `Builder ${crypto.randomUUID().slice(0, 6)} (TEST)`, email: `ana.${crypto.randomUUID().slice(0, 6)}@example.test` }).expect(201)).body.lead;
    const data = (await admin.get(`/api/crm/clients/${lead.id}/agreement-data?template_id=${t.id}`).expect(200)).body;
    expect(data.template).toMatchObject({ id: t.id, language: 'es' });
    expect(data.fields.map((f: any) => f.key)).toEqual(['client_full_name', 'client_ssn']);
    expect(data.missing_required).toEqual([]);
    const pk = (await admin.post(`/api/crm/clients/${lead.id}/agreement`).send({ send: false, template_id: t.id }).expect(201)).body;
    expect(pk).toMatchObject({ status: 'draft', filled: 1, total: 2 });
    const packets = (await admin.get('/api/agreements/packets').expect(200)).body;
    expect(packets.find((p: any) => p.id === pk.packet_id).template_name).toBe(name);

    // a new version (same PDF), approved → the old version is retired; a used version cannot be deleted
    const v2 = (await admin.post('/api/agreements/templates').send({ name, language: 'es', from_template_id: t.id }).expect(201)).body;
    expect(v2).toMatchObject({ key: t.key, version: 2, status: 'draft', source_sha256: t.source_sha256 });
    expect(v2.definition.merge_fields).toHaveLength(2);
    await admin.post(`/api/agreements/templates/${v2.id}/approve`).send({}).expect(200);
    const list = (await admin.get('/api/agreements/templates').expect(200)).body.filter((x: any) => x.key === t.key);
    expect(list.map((x: any) => [x.version, x.status])).toEqual([[2, 'approved'], [1, 'retired']]);
    expect((await admin.delete(`/api/agreements/templates/${t.id}`).expect(409)).body.error.code).toBe('template_has_agreements');
    expect((await admin.post(`/api/crm/clients/${lead.id}/agreement`).send({ send: false, template_id: t.id }).expect(409)).body.error.code).toBe('template_not_approved');
    // an unused draft can be deleted; an approved template must be retired first
    const draft = (await admin.post('/api/agreements/templates').send({ name: `Borrador ${crypto.randomUUID().slice(0, 6)} (TEST)`, pdf_base64: await pdf(1), copy_fields_from: v2.id }).expect(201)).body;
    expect(draft.definition.merge_fields.every((f: any) => f.placements.every((p: any) => p.page === 1))).toBe(true);    // positions on a missing page dropped
    await admin.delete(`/api/agreements/templates/${draft.id}`).expect(200);
    expect((await admin.delete(`/api/agreements/templates/${v2.id}`).expect(409)).body.error.code).toBe('template_in_use');
    await admin.post(`/api/agreements/templates/${v2.id}/retire`).send({}).expect(200);
    await admin.delete(`/api/agreements/templates/${v2.id}`).expect(200);
  });

  it('names new custom fields while tagging: added to the client profile, placed, renamed, moved and deleted', async () => {
    const tag = crypto.randomUUID().slice(0, 6);
    const label = `Nombre del cónyuge ${tag} (TEST)`;
    expect((await agent.post('/api/agreements/field-catalog/custom').send({ label, module: 'service_info' })).status).toBe(403);
    expect((await admin.post('/api/agreements/field-catalog/custom').send({ label: `Pick ${tag}`, module: 'service_info', type: 'dropdown' }).expect(400)).body.error.message).toMatch(/choices/);
    const cf = (await admin.post('/api/agreements/field-catalog/custom').send({ label, module: 'service_info', type: 'text', section: `Contrato ${tag}` }).expect(201)).body;
    expect(cf).toMatchObject({ label, group: 'Custom — agreement info', section: `Contrato ${tag}` });
    expect(cf.key).toMatch(/^cf_service_info_nombre_del_conyuge_/);
    expect((await admin.post('/api/agreements/field-catalog/custom').send({ label, module: 'service_info' }).expect(409)).body.error.code).toBe('field_exists');
    expect((await admin.get('/api/agreements/field-catalog').expect(200)).body.find((f: any) => f.key === cf.key)).toMatchObject({ custom: true });
    // it is on the client profile now: the record accepts it (and the layout every screen reads has it)
    const plain = cf.key.replace('cf_service_info_', '');
    const layout = (await admin.get('/api/designer/effective/layout/service_info').expect(200)).body.effective;
    expect(layout.sections.find((s: any) => s.title === `Contrato ${tag}`).fields.map((f: any) => f.key)).toContain(plain);
    const lead = (await admin.post('/api/crm/leads').send({ first_name: 'Cf', last_name: `Test ${tag} (TEST)` }).expect(201)).body.lead.id;
    await admin.put(`/api/crm/clients/${lead}/service-info`).send({ custom: { [plain]: 'Ana Prueba (TEST)' } }).expect(200);

    // rename and move to another section
    await admin.patch(`/api/agreements/field-catalog/custom/${cf.key}`).send({ label: `${label} 2`, section: `Otra sección ${tag}` }).expect(200);
    expect((await admin.get('/api/agreements/field-catalog').expect(200)).body.find((f: any) => f.key === cf.key)).toMatchObject({ label: `${label} 2`, section: `Otra sección ${tag}` });
    expect((await admin.patch('/api/agreements/field-catalog/custom/client_ssn').send({ label: 'x' }).expect(400)).body.error.message).toMatch(/built-in/);

    // placed on an approved agreement → cannot be deleted until a version without it is approved
    const t = (await admin.post('/api/agreements/templates').send({ name: `Cf template ${tag} (TEST)`, pdf_base64: await pdf(1) }).expect(201)).body;
    await admin.put(`/api/agreements/templates/${t.id}`).send({ definition: { merge_fields: [{ key: cf.key, label: 'Cónyuge', required: true, placements: [{ page: 1, x: 100, y: 500 }] }],
      signature_points: [{ id: 'client_sig_1', role: 'client', required: true, title: 'Firma', signature_at: { page: 1, x: 100, y: 120 }, date_at: null }], draft_schedule: [] } }).expect(200);
    await admin.post(`/api/agreements/templates/${t.id}/approve`).send({}).expect(200);
    const data = (await admin.get(`/api/crm/clients/${lead}/agreement-data?template_id=${t.id}`).expect(200)).body;
    expect(data.fields.find((f: any) => f.key === cf.key).value).toBe('Ana Prueba (TEST)');   // filled from the client profile
    expect((await admin.delete(`/api/agreements/field-catalog/custom/${cf.key}`).expect(409)).body.error.code).toBe('field_in_use');
    await admin.post(`/api/agreements/templates/${t.id}/retire`).send({}).expect(200);
    await admin.delete(`/api/agreements/field-catalog/custom/${cf.key}`).expect(200);
    expect((await admin.get('/api/agreements/field-catalog').expect(200)).body.find((f: any) => f.key === cf.key)).toBeUndefined();
  });
});

