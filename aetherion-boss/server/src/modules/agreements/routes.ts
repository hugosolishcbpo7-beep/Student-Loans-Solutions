import { publicBaseUrl } from '../../config.js';
import { Router } from 'express';
import { z } from 'zod';
import { ah, forbidden, notFound, unauthorized } from '../../lib/errors.js';
import { requirePerm, requireTenant } from '../../auth/service.js';
import { rateLimit } from '../../auth/ratelimit.js';
import { withTenant } from '../../db/pool.js';
import { audit } from '../../sentinel/audit.js';
import { hasPerm } from '../../auth/permissions.js';
import { readDocument } from '../documents/store.js';
import { stampAgreement } from './pdf.js';
import {
  packetInput, createPacket, sendPacket, voidPacket, countersign, packetContext, verifyEvents,
  resolveSignerToken, signerView, signerPreviewPdf, signerConsent, signerSign, signerDecline, AGREEMENT_STATUS_LABEL,
} from './service.js';
import { kickDelivery } from '../../ops/delivery.js';

const ev = (req: any) => ({ ip: req.ip ?? '', ua: req.get('user-agent') ?? '' });

// ───────────── staff: Agreement Center (session-authenticated, tenant-scoped) ─────────────
export const agreementsRouter = Router();
agreementsRouter.use('/agreements', requireTenant);

agreementsRouter.get('/agreements/templates', requirePerm('agreements.read'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(
    `SELECT t.id, t.key, t.version, t.name, t.status, t.source_sha256, t.approved_at, t.created_at, t.business_id, b.name business_name, t.disclosures,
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
agreementsRouter.post('/agreements/templates/:id/approve', requirePerm('agreements.template'), ah(async (req, res) => {
  const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => {
    const t = (await db.query(`UPDATE agreement_templates SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1 AND status = 'draft' RETURNING *`, [req.params.id, p.userId])).rows[0];
    if (!t) throw notFound('Draft template not found');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'agreements.template.approved', targetType: 'agreement_template', targetId: t.id });
    return t;
  }));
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
      signers: signers.map(({ token_hash: _t, signature_image: _i, ...s }) => ({ ...s, has_link: !!_t })), marks, events,
      chain: await verifyEvents(db, pk.id), deliveries,
      client_record: lead ? { ...lead, agreement_status_label: lead.agreement_status ? AGREEMENT_STATUS_LABEL[lead.agreement_status] : null } : null,
    };
  }));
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
  res.type('application/pdf').attachment(row.name).send(buf);
}));

// ───────────── public signer endpoints (one-time link token; no session) ─────────────
export const signRouter = Router();
signRouter.use(rateLimit({ windowMs: 60_000, max: 60 }));
const tokenOf = async (req: any) => { const t = await resolveSignerToken(String(req.params.token ?? '')); if (!t) throw unauthorized('This signing link is invalid, expired, revoked or already used'); return t; };
signRouter.get('/:token', ah(async (req, res) => res.json(await signerView(await tokenOf(req), ev(req)))));
signRouter.get('/:token/document.pdf', ah(async (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.type('application/pdf').send(await signerPreviewPdf(await tokenOf(req))); }));
signRouter.post('/:token/consent', ah(async (req, res) => {
  z.object({ agree_electronic_records: z.literal(true), acknowledge_disclosures: z.literal(true) }).parse(req.body);
  res.json(await signerConsent(await tokenOf(req), ev(req)));
}));
signRouter.post('/:token/sign', ah(async (req, res) => res.json(await signerSign(await tokenOf(req), req.body, ev(req)))));
signRouter.post('/:token/decline', ah(async (req, res) => res.json(await signerDecline(await tokenOf(req), req.body, ev(req)))));
