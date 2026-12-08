import { publicBaseUrl } from '../../config.js';
import { Router } from 'express';
import { z } from 'zod';
import { ah, forbidden, notFound, unauthorized, AppError, badRequest } from '../../lib/errors.js';
import { requirePerm, requireTenant } from '../../auth/service.js';
import { rateLimit } from '../../auth/ratelimit.js';
import { withTenant } from '../../db/pool.js';
import { audit } from '../../sentinel/audit.js';
import { hasPerm } from '../../auth/permissions.js';
import { readDocument, storeDocument, removeDocumentIfUnused, purgeStoredFile } from '../documents/store.js';
import { stampAgreement, type TemplateDef } from './pdf.js';
import { PDFDocument } from 'pdf-lib';
import { agreementFieldCatalog, agreementValues } from '../clientservice.routes.js';
import { loadSlfTemplateAssets } from './service.js';
import { createDraft, publish, getLayout, layoutFields } from '../designer/service.js';
import {
  packetInput, createPacket, sendPacket, voidPacket, countersign, packetContext, verifyEvents,
  resolveSignerToken, signerView, signerPreviewPdf, signerConsent, signerSign, signerDecline, signerProgress, AGREEMENT_STATUS_LABEL, resolveCopyToken, clientCopy,
} from './service.js';
import { kickDelivery } from '../../ops/delivery.js';
import { bus } from '../../events/bus.js';

const ev = (req: any) => ({ ip: req.ip ?? '', ua: req.get('user-agent') ?? '' });

// ───────────── staff: Agreement Center (session-authenticated, tenant-scoped) ─────────────
export const agreementsRouter = Router();
agreementsRouter.use('/agreements', requireTenant);

agreementsRouter.get('/agreements/templates', requirePerm('agreements.read'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(
    `SELECT t.id, t.key, t.version, t.name, t.status, t.source_sha256, t.approved_at, t.created_at, t.business_id, b.name business_name, t.disclosures, t.language, t.doc_type, t.origin, t.file_types, t.campaign_ids,
            jsonb_array_length(t.definition->'signature_points') signature_points, jsonb_array_length(t.definition->'merge_fields') merge_fields,
            (SELECT count(*)::int FROM agreement_packets p WHERE p.template_id = t.id) packets
       FROM agreement_templates t LEFT JOIN businesses b ON b.id = t.business_id ORDER BY t.key, (t.status = 'approved') DESC, t.version DESC`)).rows));
}));
agreementsRouter.get('/agreements/templates/:id', requirePerm('agreements.read'), ah(async (req, res) => {
  const t = await withTenant(req.principal!.tenantId!, async (db) => (await db.query(`SELECT * FROM agreement_templates WHERE id = $1`, [req.params.id])).rows[0]);
  if (!t) throw notFound('Template not found');
  res.json(t);
}));
agreementsRouter.get('/agreements/templates/:id/source.pdf', requirePerm('agreements.read'), ah(async (req, res) => {
  const { buf } = await withTenant(req.principal!.tenantId!, async (db) => {
    const t = (await db.query(`SELECT source_document_id FROM agreement_templates WHERE id = $1`, [req.params.id])).rows[0];
    if (!t) throw notFound('Template not found');
    return readDocument(db, t.source_document_id);
  });
  res.type('application/pdf').send(buf);
}));
/** Approving a draft makes it the version used for new agreements: older approved versions of the same template are retired. */
agreementsRouter.post('/agreements/templates/:id/approve', requirePerm('agreements.template'), ah(async (req, res) => {
  const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => {
    const d = (await db.query(`SELECT * FROM agreement_templates WHERE id = $1 AND status = 'draft' FOR UPDATE`, [req.params.id])).rows[0];
    if (!d) throw notFound('Draft template not found');
    const def = d.definition as TemplateDef;
    if (!def.signature_points?.some((s) => s.role === 'client' && s.required)) throw new AppError(422, 'no_client_signature', 'Place at least one required client signature before approving');
    // a new version keeps the "Used for" file types and campaigns of the version it replaces (unless it has its own)
    const t = (await db.query(`UPDATE agreement_templates SET status = 'approved', approved_by = $2, approved_at = now(),
        file_types = CASE WHEN file_types = '{}' THEN coalesce((SELECT o.file_types FROM agreement_templates o WHERE o.key = agreement_templates.key AND o.id <> $1 AND o.status = 'approved' ORDER BY o.version DESC LIMIT 1), '{}') ELSE file_types END,
        campaign_ids = CASE WHEN campaign_ids = '{}' THEN coalesce((SELECT o.campaign_ids FROM agreement_templates o WHERE o.key = agreement_templates.key AND o.id <> $1 AND o.status = 'approved' ORDER BY o.version DESC LIMIT 1), '{}') ELSE campaign_ids END
      WHERE id = $1 RETURNING *`, [d.id, p.userId])).rows[0];
    const retired =(await db.query(`UPDATE agreement_templates SET status = 'retired' WHERE key = $1 AND id <> $2 AND status = 'approved' RETURNING version`, [t.key, t.id])).rows.map((r) => r.version);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'agreements.template.approved', targetType: 'agreement_template', targetId: t.id, detail: { key: t.key, version: t.version, retired_versions: retired } });
    return t;
  }));
}));

/** "Used for": the client file types and campaigns whose Docs tab uses this template by default (owner request 2026-12-07:
 *  "each campaign will have their own documents"). Not part of the frozen document, so it can change on approved ones. */
const FILE_TYPES = ['general', 'student_loan', 'debt_settlement', 'mca_financing', 'mca_debt_resolution', 'auto_refinance', 'medical_bills', 'personal_loan', 'debt_validation'] as const;
agreementsRouter.put('/agreements/templates/:id/usage', requirePerm('agreements.template'), ah(async (req, res) => {
  const p = req.principal!;
  const b = z.object({ file_types: z.array(z.enum(FILE_TYPES)).max(FILE_TYPES.length), campaign_ids: z.array(z.string().uuid()).max(50) }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const t = (await db.query(`SELECT id, name, version FROM agreement_templates WHERE id = $1`, [req.params.id])).rows[0];
    if (!t) throw notFound('Template not found');
    if (b.campaign_ids.length && (await db.query(`SELECT count(*)::int n FROM campaigns WHERE id = ANY($1::uuid[])`, [b.campaign_ids])).rows[0].n !== new Set(b.campaign_ids).size) throw badRequest('Unknown campaign');
    const r = (await db.query(`UPDATE agreement_templates SET file_types = $2, campaign_ids = $3::uuid[] WHERE id = $1 RETURNING id, file_types, campaign_ids`, [t.id, [...new Set(b.file_types)], [...new Set(b.campaign_ids)]])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'agreements.template.usage', targetType: 'agreement_template', targetId: t.id, detail: b });
    return r;
  }));
}));

// ───────────── template builder (upload a PDF, place CRM fields, signatures and dates on its pages) ─────────────
agreementsRouter.get('/agreements/field-catalog', requirePerm('agreements.read'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, (db) => agreementFieldCatalog(db, req.principal!.tenantId!)));
}));

/** New custom field, named by staff while tagging an agreement: it is added to the client profile (System Designer layout
 *  of the client file or Agreement Info, published at once — the same change System Designer makes), so the value is
 *  collected on the client record, then placed on the template like any other CRM field. Never required on the record
 *  itself (that would block saving existing clients); "Required before sending" is set per template. */
const CF_TYPES = ['text', 'long_text', 'number', 'currency', 'percentage', 'date', 'boolean', 'dropdown', 'email', 'phone'] as const;
const customFieldIn = z.object({
  label: z.string().trim().min(1).max(80),
  module: z.enum(['leads', 'service_info', 'debts']),
  type: z.enum(CF_TYPES).default('text'),
  section: z.string().trim().min(1).max(80).default('Agreement fields'),
  options: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
  help: z.string().trim().max(200).optional(),
}).strict();
agreementsRouter.post('/agreements/field-catalog/custom', requirePerm('agreements.template', 'designer.write', 'designer.publish'), ah(async (req, res) => {
  const p = req.principal!; const b = customFieldIn.parse(req.body);
  if (b.type === 'dropdown' && !b.options?.length) throw badRequest('Add the dropdown choices');
  const out = await withTenant(p.tenantId!, async (db) => {
    const cur = await getLayout(db, p.tenantId!, b.module);
    const doc: any = cur ? structuredClone(cur) : { sections: [], list_columns: [] };
    const taken = new Set(layoutFields(doc).map((f: any) => f.key));
    if (layoutFields(doc).some((f: any) => f.label.trim().toLowerCase() === b.label.toLowerCase())) throw new AppError(409, 'field_exists', `A field named “${b.label}” already exists in this tab — pick it from the list`);
    const base = slug(b.label).slice(0, 40); let key = base; let n = 2; while (taken.has(key)) key = `${base}_${n++}`;
    let sec = doc.sections.find((s: any) => s.title.trim().toLowerCase() === b.section.toLowerCase());
    if (!sec) {
      if (doc.sections.length >= 20) throw badRequest('This tab already has 20 sections; choose an existing one');
      const ids = new Set(doc.sections.map((s: any) => s.id)); let id = slug(b.section).slice(0, 40); let i = 2; while (ids.has(id)) id = `${slug(b.section).slice(0, 40)}_${i++}`;
      sec = { id, title: b.section, columns: 2, fields: [] }; doc.sections.push(sec);
    }
    sec.fields.push({ key, label: b.label, type: b.type, required: false, ...(b.type === 'dropdown' ? { options: b.options } : {}), ...(b.help ? { help: b.help } : {}) });
    const d = await createDraft(db, p, { kind: 'layout', key: b.module, scope_level: 'tenant', document: doc, note: `Field “${b.label}” added from the agreement template builder` });
    await publish(db, p, d.id, { acknowledge_warnings: true });
    return { key: `cf_${b.module}_${key}`, label: b.label, type: 'text', sensitive: false, group: b.module === 'leads' ? 'Custom — client' : b.module === 'debts' ? 'Custom — loans' : 'Custom — agreement info', section: sec.title };
  });
  res.status(201).json(out);
}));

/** Rename / move to another section / delete a custom field from the template builder. Deleting removes the field from the
 *  client profile (values already saved stay in the record's history, like System Designer). A field placed on an approved
 *  template cannot be deleted — that agreement must keep filling it; start a new version without it first. */
const cfKey = (k: string) => { const m = /^cf_(leads|service_info|debts)_([a-z][a-z0-9_]*)$/.exec(k); if (!m) throw badRequest('Only custom fields can be changed here; built-in CRM fields are part of the system'); return { module: m[1] as 'leads' | 'service_info' | 'debts', key: m[2] }; };
const editLayout = async (db: any, p: any, module: 'leads' | 'service_info' | 'debts', note: string, fn: (doc: any) => void) => {
  const cur = await getLayout(db, p.tenantId!, module); if (!cur) throw notFound('Field not found');
  const doc: any = structuredClone(cur); fn(doc);
  doc.sections = doc.sections.filter((s: any) => s.fields.length || doc.sections.length === 1);
  const keys = new Set(layoutFields(doc).map((f: any) => f.key)); doc.list_columns = (doc.list_columns ?? []).filter((k: string) => keys.has(k));
  const d = await createDraft(db, p, { kind: 'layout', key: module, scope_level: 'tenant', document: doc, note });
  await publish(db, p, d.id, { acknowledge_warnings: true });
};
agreementsRouter.patch('/agreements/field-catalog/custom/:key', requirePerm('agreements.template', 'designer.write', 'designer.publish'), ah(async (req, res) => {
  const p = req.principal!; const { module, key } = cfKey(req.params.key);
  const b = z.object({ label: z.string().trim().min(1).max(80).optional(), section: z.string().trim().min(1).max(80).optional() }).strict().parse(req.body);
  await withTenant(p.tenantId!, (db) => editLayout(db, p, module, `Field “${key}” changed from the agreement template builder`, (doc) => {
    const si = doc.sections.findIndex((s: any) => s.fields.some((f: any) => f.key === key)); if (si < 0) throw notFound('Field not found');
    const fi = doc.sections[si].fields.findIndex((f: any) => f.key === key); const f = doc.sections[si].fields[fi];
    if (b.label) {
      if (layoutFields(doc).some((x: any) => x.key !== key && x.label.trim().toLowerCase() === b.label!.toLowerCase())) throw new AppError(409, 'field_exists', `A field named “${b.label}” already exists in this tab`);
      f.label = b.label;
    }
    if (b.section && b.section.toLowerCase() !== doc.sections[si].title.trim().toLowerCase()) {
      doc.sections[si].fields.splice(fi, 1);
      let to = doc.sections.find((s: any) => s.title.trim().toLowerCase() === b.section!.toLowerCase());
      if (!to) { if (doc.sections.length >= 20) throw badRequest('This tab already has 20 sections'); const ids = new Set(doc.sections.map((s: any) => s.id)); let id = slug(b.section).slice(0, 40); let i = 2; while (ids.has(id)) id = `${slug(b.section).slice(0, 40)}_${i++}`; to = { id, title: b.section, columns: 2, fields: [] }; doc.sections.push(to); }
      to.fields.push(f);
    }
  }));
  res.json({ ok: true });
}));
agreementsRouter.delete('/agreements/field-catalog/custom/:key', requirePerm('agreements.template', 'designer.write', 'designer.publish'), ah(async (req, res) => {
  const p = req.principal!; const { module, key } = cfKey(req.params.key);
  await withTenant(p.tenantId!, async (db) => {
    const used = (await db.query(`SELECT name, version FROM agreement_templates WHERE status = 'approved' AND definition->'merge_fields' @> $1::jsonb`, [JSON.stringify([{ key: req.params.key }])])).rows;
    if (used.length) throw new AppError(409, 'field_in_use', `This field is on an approved agreement (${used.map((u) => `${u.name} v${u.version}`).join(', ')}). Start a new version without it, approve that, then delete the field.`);
    await editLayout(db, p, module, `Field “${key}” deleted from the agreement template builder`, (doc) => {
      const before = layoutFields(doc).length;
      for (const s of doc.sections) s.fields = s.fields.filter((f: any) => f.key !== key);
      if (layoutFields(doc).length === before) throw notFound('Field not found');
    });
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'agreements.custom_field.deleted', targetType: 'layout', targetId: `${module}.${key}` });
  });
  res.json({ ok: true });
}));

const slug = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 't_$1').slice(0, 50) || 'agreement';
const tplMeta = { name: z.string().trim().min(3).max(120), language: z.enum(['en', 'es']).default('en'), doc_type: z.enum(['service_agreement', 'other']).default('service_agreement') };

/** New template: upload a PDF (new document, or a new version of an existing one with `key`), or start a new version of an
 *  existing template from its own PDF (`from_template_id`). Field positions can be copied from another template. */
agreementsRouter.post('/agreements/templates', requirePerm('agreements.template'), ah(async (req, res) => {
  const p = req.principal!;
  const b = z.object({ ...tplMeta, pdf_base64: z.string().max(14_000_000).optional(), key: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/).optional(),
    from_template_id: z.string().uuid().optional(), copy_fields_from: z.string().uuid().optional() }).strict().parse(req.body);
  if (!b.pdf_base64 && !b.from_template_id) throw badRequest('Upload the PDF, or choose the template to start a new version of');
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const src = b.from_template_id ? (await db.query(`SELECT * FROM agreement_templates WHERE id = $1`, [b.from_template_id])).rows[0] : null;
    if (b.from_template_id && !src) throw notFound('Template not found');
    let docId: string; let sha: string; let pages: number;
    if (b.pdf_base64) {
      const buf = Buffer.from(b.pdf_base64, 'base64');
      if (buf.subarray(0, 5).toString() !== '%PDF-') throw badRequest('The file is not a PDF');
      try { pages = (await PDFDocument.load(buf)).getPageCount(); } catch { throw badRequest('The PDF could not be read (it may be encrypted or damaged)'); }
      const d = await storeDocument(db, p.tenantId!, { name: `${b.name}.pdf`, mime: 'application/pdf', buf, category: 'agreement_template', uploaded_by: p.userId });
      docId = d.id; sha = d.sha256;
    } else { docId = src.source_document_id; sha = src.source_sha256; pages = (src.definition as TemplateDef).pages; }
    const copyFrom = b.copy_fields_from ? (await db.query(`SELECT definition, disclosures FROM agreement_templates WHERE id = $1`, [b.copy_fields_from])).rows[0] : src;
    const empty: TemplateDef = { pages, signature_points: [], not_signed: [], merge_fields: [], draft_schedule: [], excluded_fields: [] };
    const def: TemplateDef = copyFrom ? { ...(copyFrom.definition as TemplateDef), pages } : empty;
    // keep only positions that exist in this PDF
    const onPage = (pl: { page: number }) => pl.page <= pages;
    def.merge_fields = def.merge_fields.map((f) => ({ ...f, placements: f.placements.filter(onPage) })).filter((f) => f.placements.length);
    def.signature_points = def.signature_points.filter((x) => onPage(x.signature_at)).map((x) => ({ ...x, date_at: x.date_at && onPage(x.date_at) ? x.date_at : null }));
    def.draft_schedule = def.draft_schedule.filter((x) => onPage(x.date_at) && onPage(x.amount_at));
    def.not_signed = def.not_signed.filter(onPage);
    const key = src?.key ?? b.key ?? slug(b.name);
    const v = (await db.query(`SELECT coalesce(max(version),0)+1 n FROM agreement_templates WHERE key = $1`, [key])).rows[0].n;
    const disclosures = copyFrom?.disclosures ?? loadSlfTemplateAssets().disclosures;
    const t = (await db.query(`INSERT INTO agreement_templates (tenant_id, business_id, key, version, name, status, source_document_id, source_sha256, definition, disclosures, created_by, language, doc_type, origin)
      VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8,$9,$10,$11,$12,'builder') RETURNING *`,
      [p.tenantId, src?.business_id ?? (await db.query(`SELECT id FROM businesses WHERE slug = 'student-loans-solutions'`)).rows[0]?.id ?? null, key, v, b.name, docId, sha, JSON.stringify(def), JSON.stringify(disclosures), p.userId, b.language, b.doc_type])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'agreements.template.created', targetType: 'agreement_template', targetId: t.id, detail: { key, version: v, sha256: sha, language: b.language } });
    return t;
  }));
}));

const pl = z.object({ page: z.number().int().min(1).max(500), x: z.number().min(0).max(2000), y: z.number().min(0).max(2000) });
const defIn = z.object({
  signature_points: z.array(z.object({ id: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/), role: z.enum(['client', 'company']), kind: z.enum(['signature', 'initials']).default('signature'), required: z.boolean(), title: z.string().trim().min(1).max(120),
    note: z.string().max(200).nullable().optional(), signature_at: pl, date_at: pl.nullable() })).max(80),
  not_signed: z.array(z.object({ id: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/), page: z.number().int().min(1), title: z.string().max(120), reason: z.string().max(300) })).max(40).default([]),
  merge_fields: z.array(z.object({ key: z.string().max(90), label: z.string().trim().min(1).max(120), required: z.boolean(),
    placements: z.array(pl.extend({ w: z.number().min(20).max(560).optional(), lines: z.union([z.literal(1), z.literal(2)]).optional() })).min(1).max(30) })).max(250),
  draft_schedule: z.array(z.object({ n: z.number().int().min(1).max(24), date_at: pl, amount_at: pl })).max(24),
  excluded_fields: z.array(z.object({ label: z.string().max(120), page: z.number().int().min(1), reason: z.string().max(300) })).max(40).default([]),
  text_edits: z.array(z.object({ id: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/), page: z.number().int().min(1).max(500), x: z.number().min(0).max(2000), y: z.number().min(0).max(2000),
    w: z.number().min(2).max(600), size: z.number().min(5).max(40), style: z.enum(['bold-italic', 'bold', 'italic', 'regular']), text: z.string().max(200) })).max(200).default([]),
});

/** Save a draft: name/language/type, disclosures, and the field map. Field keys must come from the CRM catalog; type and
 *  sensitivity come from the catalog too (a card number or SSN is always treated as sensitive). */
agreementsRouter.put('/agreements/templates/:id', requirePerm('agreements.template'), ah(async (req, res) => {
  const p = req.principal!;
  const b = z.object({ name: tplMeta.name.optional(), language: z.enum(['en', 'es']).optional(), doc_type: z.enum(['service_agreement', 'other']).optional(),
    disclosures: z.array(z.string().trim().min(5).max(600)).min(1).max(20).optional(), definition: defIn.optional() }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const t = (await db.query(`SELECT * FROM agreement_templates WHERE id = $1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!t) throw notFound('Template not found');
    if (t.status !== 'draft' && (b.definition || b.disclosures)) throw new AppError(409, 'template_frozen', 'An approved template cannot be changed. Start a new version.');
    const sets: [string, unknown][] = [];
    if (b.name) sets.push(['name', b.name]); if (b.language) sets.push(['language', b.language]); if (b.doc_type) sets.push(['doc_type', b.doc_type]);
    if (b.disclosures) sets.push(['disclosures', JSON.stringify(b.disclosures)]);
    if (b.definition) {
      const { buf } = await readDocument(db, t.source_document_id);
      const pdf = await PDFDocument.load(buf); const sizes = pdf.getPages().map((pg) => pg.getSize());
      const errors: Record<string, string> = {};
      const check = (where: string, x: { page: number; x: number; y: number }) => { const sz = sizes[x.page - 1]; if (!sz) errors[where] = `page ${x.page} does not exist (the PDF has ${sizes.length})`; else if (x.x > sz.width || x.y > sz.height) errors[where] = `outside page ${x.page}`; };
      const catalog = new Map((await agreementFieldCatalog(db, p.tenantId!)).map((f) => [f.key, f]));
      const seen = new Set<string>();
      const merge = b.definition.merge_fields.map((f) => {
        const c = catalog.get(f.key);
        if (!c) errors[f.key] = 'not a CRM field (choose one from the field list)';
        if (seen.has(f.key)) errors[f.key] = 'placed twice as separate fields; add a second position to the same field instead';
        seen.add(f.key); f.placements.forEach((x, i) => check(`${f.key}[${i + 1}]`, x));
        return { key: f.key, label: f.label, type: c?.type ?? 'text', sensitive: c?.sensitive ?? false, required: f.required, placements: f.placements };
      });
      const ids = new Set<string>();
      for (const sp of b.definition.signature_points) { if (ids.has(sp.id)) errors[sp.id] = 'duplicate signature id'; ids.add(sp.id); check(`${sp.id}.signature`, sp.signature_at); if (sp.date_at) check(`${sp.id}.date`, sp.date_at); }
      const ns = new Set<number>();
      for (const r of b.definition.draft_schedule) { if (ns.has(r.n)) errors[`draft_${r.n}`] = 'duplicate draft row'; ns.add(r.n); check(`draft_${r.n}.date`, r.date_at); check(`draft_${r.n}.amount`, r.amount_at); }
      for (const e of b.definition.text_edits) check(`${e.id}.text`, e);
      if (Object.keys(errors).length) throw new AppError(400, 'validation_failed', 'Some fields cannot be placed', errors);
      const def: TemplateDef = { pages: sizes.length, signature_points: b.definition.signature_points.map((x) => ({ ...x, note: x.note ?? null })), not_signed: b.definition.not_signed,
        merge_fields: merge, draft_schedule: [...b.definition.draft_schedule].sort((x, y) => x.n - y.n), excluded_fields: b.definition.excluded_fields, text_edits: b.definition.text_edits };
      sets.push(['definition', JSON.stringify(def)]);
    }
    if (!sets.length) throw badRequest('Nothing to save');
    const r = (await db.query(`UPDATE agreement_templates SET ${sets.map(([k], i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [t.id, ...sets.map(([, v]) => v)])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'agreements.template.edited', targetType: 'agreement_template', targetId: t.id, detail: { fields: sets.map(([k]) => k) } });
    return r;
  }));
}));

agreementsRouter.post('/agreements/templates/:id/retire', requirePerm('agreements.template'), ah(async (req, res) => {
  const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => {
    const t = (await db.query(`UPDATE agreement_templates SET status = 'retired' WHERE id = $1 AND status = 'approved' RETURNING *`, [req.params.id])).rows[0];
    if (!t) throw notFound('Approved template not found');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'agreements.template.retired', targetType: 'agreement_template', targetId: t.id });
    return t;
  }));
}));

/** Delete a draft, or a retired version no agreement was created from (with its PDF when nothing else uses it). */
agreementsRouter.delete('/agreements/templates/:id', requirePerm('agreements.template'), ah(async (req, res) => {
  const p = req.principal!;
  const file = await withTenant(p.tenantId!, async (db) => {
    const t = (await db.query(`SELECT t.*, EXISTS (SELECT 1 FROM agreement_packets k WHERE k.template_id = t.id) used FROM agreement_templates t WHERE t.id = $1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!t) throw notFound('Template not found');
    if (t.status === 'approved') throw new AppError(409, 'template_in_use', 'Retire the template before deleting it');
    if (t.used) throw new AppError(409, 'template_has_agreements', 'Agreements were created from this version, so it is kept (retired) to keep them verifiable');
    await db.query(`DELETE FROM agreement_templates WHERE id = $1`, [t.id]);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'agreements.template.deleted', targetType: 'agreement_template', targetId: t.id, detail: { key: t.key, version: t.version, status: t.status } });
    return removeDocumentIfUnused(db, t.source_document_id);
  });
  if (file) purgeStoredFile(file);
  res.json({ ok: true });
}));

/** Preview a template with a client's data (sensitive values masked) or, without a client, with the field names. */
agreementsRouter.post('/agreements/templates/:id/preview.pdf', requirePerm('agreements.read'), ah(async (req, res) => {
  const p = req.principal!;
  const b = z.object({ lead_id: z.string().uuid().optional(), definition: defIn.optional() }).strict().parse(req.body ?? {});
  const pdf = await withTenant(p.tenantId!, async (db) => {
    const t = (await db.query(`SELECT * FROM agreement_templates WHERE id = $1`, [req.params.id])).rows[0];
    if (!t) throw notFound('Template not found');
    const catalog = new Map((await agreementFieldCatalog(db, p.tenantId!)).map((f) => [f.key, f]));
    const def: TemplateDef = b.definition ? { pages: (t.definition as TemplateDef).pages, ...b.definition,
      signature_points: b.definition.signature_points.map((x) => ({ ...x, note: x.note ?? null })),
      merge_fields: b.definition.merge_fields.map((f) => ({ ...f, type: catalog.get(f.key)?.type ?? 'text', sensitive: catalog.get(f.key)?.sensitive ?? false })) } : t.definition;
    const { buf } = await readDocument(db, t.source_document_id);
    if (b.lead_id) {
      // users allowed to see full identifiers (crm.pii) preview the SSN / ID in full, as the agreement prints them; audited
      const full = hasPerm(p.permissions, 'crm.pii');
      const { values, drafts } = await agreementValues(db, b.lead_id, full, req.principal!.displayName);
      if (full) await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'agreements.preview.full_identifiers', targetType: 'lead', targetId: b.lead_id, detail: { template: t.id } });
      return stampAgreement(buf, def, values, { maskSensitive: true, draft: drafts });
    }
    const values = Object.fromEntries(def.merge_fields.map((f) => [f.key, `[${f.label}]`]));
    const sigs = Object.fromEntries(def.signature_points.map((x) => [x.id, { name: `${x.role === 'client' ? 'Client' : 'Company'} signature`, date: 'Date' }]));
    return stampAgreement(buf, def, values, { maskSensitive: false, draft: def.draft_schedule.map((r) => ({ date: `Draft ${r.n} date`, amount: `${r.n}.00` })), signatures: sigs });
  });
  res.setHeader('Cache-Control', 'no-store');
  res.type('application/pdf').send(pdf);
}));

agreementsRouter.get('/agreements/packets', requirePerm('agreements.read'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(
    `SELECT p.id, p.title, p.status, p.created_at, p.sent_at, p.completed_at, p.snapshot_sha256, p.signed_sha256, p.lead_id, t.name template_name, t.version template_version,
            (SELECT json_agg(json_build_object('role', s.role, 'name', s.name, 'status', s.status, 'signed_at', s.signed_at) ORDER BY s.role) FROM agreement_signers s WHERE s.packet_id = p.id) signers
       FROM agreement_packets p JOIN agreement_templates t ON t.id = p.template_id ORDER BY p.created_at DESC LIMIT 300`)).rows));
}));
agreementsRouter.post('/agreements/packets', requirePerm('agreements.send'), ah(async (req, res) => {
  const b = packetInput.parse(req.body);
  res.status(201).json(await withTenant(req.principal!.tenantId!, (db) => createPacket(db, req.principal!, b)));
}));
agreementsRouter.get('/agreements/packets/:id', requirePerm('agreements.read'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => {
    const { pk, t, def, signers, marks } = await packetContext(db, req.params.id);
    const events = (await db.query(`SELECT seq, event_type, actor, detail, document_sha256, created_at, hash FROM agreement_events WHERE packet_id = $1 ORDER BY seq`, [pk.id])).rows;
    const { values_enc: _omit, ...packet } = pk;
    const deliveries = (await db.query(
      `SELECT id, channel, recipient, subject, delivery_status, attempts, last_attempt_at, delivered_at, provider_message_id, provider_response, last_error, created_at
         FROM outbox_messages WHERE packet_id = $1 ORDER BY created_at DESC`, [pk.id])).rows;
    const lead = pk.lead_id ? (await db.query(`SELECT id, first_name, last_name, email, agreement_status, agreement_status_at, agreement_packet_id FROM leads WHERE id = $1`, [pk.lead_id])).rows[0] : null;
    return {
      packet, template: { id: t.id, name: t.name, key: t.key, version: t.version, source_sha256: t.source_sha256 }, definition: def,
      signers: signers.map(({ token_hash: _t, signature_image: _i, initials_image: _n, copy_token_hash: _c, ...s }) => ({ ...s, has_link: !!_t, has_copy_link: !!_c })), marks, events,
      chain: await verifyEvents(db, pk.id), deliveries,
      client_record: lead ? { ...lead, agreement_status_label: lead.agreement_status ? AGREEMENT_STATUS_LABEL[lead.agreement_status] : null } : null,
    };
  }));
}));
/** E-sign news for the notification bell: agreements the client completed, declined or opened recently, and agreements
 *  that could not be sent because the signing agent has not adopted a signature. */
agreementsRouter.get('/agreements/notifications', requirePerm('agreements.read'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(
    `SELECT p.id, p.title, p.lead_id, p.status,
            CASE WHEN p.status = 'completed' THEN 'completed' WHEN p.status = 'declined' THEN 'declined' ELSE 'opened' END kind,
            coalesce(p.completed_at, p.declined_at, c.viewed_at) at
       FROM agreement_packets p JOIN agreement_signers c ON c.packet_id = p.id AND c.role = 'client'
      WHERE (p.status = 'completed' AND p.completed_at > now() - interval '3 days')
         OR (p.status = 'declined' AND p.declined_at > now() - interval '7 days')
         OR (p.status IN ('viewed', 'partially_signed') AND c.signed_at IS NULL AND c.viewed_at > now() - interval '2 days')
      ORDER BY 6 DESC LIMIT 15`)).rows));
}));
agreementsRouter.post('/agreements/packets/:id/send', requirePerm('agreements.send'), ah(async (req, res) => {
  const base = publicBaseUrl(req);
  const r = await withTenant(req.principal!.tenantId!, (db) => sendPacket(db, req.principal!, req.params.id, base));
  kickDelivery();   // committed: attempt SMTP delivery now (the worker also retries)
  res.json(r);
}));
agreementsRouter.post('/agreements/packets/:id/countersign', requirePerm('agreements.send'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, (db) => countersign(db, req.principal!, req.params.id, req.body)));
}));
agreementsRouter.post('/agreements/packets/:id/void', requirePerm('agreements.send'), ah(async (req, res) => {
  const b = z.object({ reason: z.string().min(3).max(300) }).parse(req.body);
  await withTenant(req.principal!.tenantId!, (db) => voidPacket(db, req.principal!, req.params.id, b.reason));
  res.json({ ok: true });
}));
/** Prefilled review copy (staff). Sensitive values unmasked only for users who can send agreements. */
agreementsRouter.get('/agreements/packets/:id/preview.pdf', requirePerm('agreements.read'), ah(async (req, res) => {
  const p = req.principal!;
  const pdf = await withTenant(p.tenantId!, async (db) => {
    const { t, def, payload } = await packetContext(db, req.params.id);
    const { buf } = await readDocument(db, t.source_document_id);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'agreements.preview.viewed', targetType: 'agreement_packet', targetId: req.params.id });
    return stampAgreement(buf, def, payload.values, { maskSensitive: !hasPerm(p.permissions, 'agreements.send'), draft: payload.draft_schedule });
  });
  res.type('application/pdf').send(pdf);
}));
agreementsRouter.get('/agreements/packets/:id/signed.pdf', requirePerm('agreements.read'), ah(async (req, res) => {
  const p = req.principal!;
  const { buf, row } = await withTenant(p.tenantId!, async (db) => {
    const pk = (await db.query(`SELECT signed_document_id FROM agreement_packets WHERE id = $1`, [req.params.id])).rows[0];
    if (!pk?.signed_document_id) throw notFound('Not signed yet');
    if (!hasPerm(p.permissions, 'docs.read')) throw forbidden('Missing permission: docs.read');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'agreements.signed.downloaded', targetType: 'agreement_packet', targetId: req.params.id });
    return readDocument(db, pk.signed_document_id);
  });
  // `?inline=1` opens it in the browser to review; otherwise it downloads to the computer
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Disposition', `${req.query.inline ? 'inline' : 'attachment'}; filename="${String(row.name).replace(/[^\w .-]/g, '')}"`);
  res.type('application/pdf').send(buf);
}));

// ───────────── public signer endpoints (one-time link token; no session) ─────────────
export const signRouter = Router();
signRouter.use(rateLimit({ windowMs: 60_000, max: 60 }));
const tokenOf = async (req: any) => { const t = await resolveSignerToken(String(req.params.token ?? '')); if (!t) throw unauthorized('This signing link is invalid, expired, revoked or already used'); return t; };
/** The client has no staff session, so the whole-system sync does not see their actions. After the change is committed
 *  (response finished), tell the tenant's open screens — the client file's Docs tab, the Agreement Center — to re-read:
 *  "Document Opened", "Completed", "Declined" show up without a reload. No record data is sent. */
const announceSigner = (res: any, tok: { tenantId: string }, what: string) => res.on('finish', () => {
  if (res.statusCode < 400) bus.publish({ tenantId: tok.tenantId, type: 'data.changed', payload: { area: 'agreements', lead_id: null, route: `signer ${what}`, by: 'client' } });
});
signRouter.get('/:token', ah(async (req, res) => { const tok = await tokenOf(req); announceSigner(res, tok, 'viewed'); res.json(await signerView(tok, ev(req))); }));
/** `?download=1` saves the file to the device (attachment); otherwise it opens in the browser. */
const pdfDisposition = (req: any, name: string) => `${req.query.download ? 'attachment' : 'inline'}; filename="${name.replace(/[^\w .-]/g, '')}"`;
signRouter.get('/:token/document.pdf', ah(async (req, res) => {
  const { buf, name } = await signerPreviewPdf(await tokenOf(req), ev(req));
  res.setHeader('Cache-Control', 'no-store'); res.setHeader('Content-Disposition', pdfDisposition(req, name));
  res.type('application/pdf').send(buf);
}));
signRouter.post('/:token/consent', ah(async (req, res) => {
  z.object({ agree_electronic_records: z.literal(true), acknowledge_disclosures: z.literal(true) }).parse(req.body);
  const tok = await tokenOf(req); announceSigner(res, tok, 'consent');
  res.json(await signerConsent(tok, ev(req)));
}));
signRouter.post('/:token/sign', ah(async (req, res) => { const tok = await tokenOf(req); announceSigner(res, tok, 'signed'); const r = await signerSign(tok, req.body, ev(req)); kickDelivery(); res.json(r); }));   // completion email goes out now
/** The client's copy from the "Document Successfully Signed" email: read-only, sensitive values masked, 30 days. */
signRouter.get('/copy/:token/document.pdf', ah(async (req, res) => {
  const tok = await resolveCopyToken(String(req.params.token ?? ''));
  if (!tok) throw unauthorized('This document link is invalid or has expired. Contact Student Loans Solutions for a copy.');
  const { buf, name } = await clientCopy(tok, ev(req));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Disposition', pdfDisposition(req, name));
  res.type('application/pdf').send(buf);
}));
signRouter.post('/:token/progress', ah(async (req, res) => { const tok = await tokenOf(req); announceSigner(res, tok, 'progress'); res.json(await signerProgress(tok, req.body)); }));
signRouter.post('/:token/decline', ah(async (req, res) => { const tok = await tokenOf(req); announceSigner(res, tok, 'declined'); res.json(await signerDecline(tok, req.body, ev(req))); }));
