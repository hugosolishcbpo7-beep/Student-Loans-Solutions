/**
 * Customer portal (borrowers/clients) and employee portal (self-service).
 * Customers are tenant users with ONLY 'portal.customer'; every query is additionally bound to their own lead id.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { ah, AppError, badRequest, forbidden, notFound, unauthorized } from '../lib/errors.js';
import { requirePerm, requireTenant, hashPassword, validatePasswordStrength } from '../auth/service.js';
import { rateLimit } from '../auth/ratelimit.js';
import { withTenant, withPlatform, type Db } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { encrypt, randomToken, sha256 } from '../sentinel/crypto.js';
import { config } from '../config.js';
import { bus } from '../events/bus.js';
import { storeDocument, readDocument } from './documents/store.js';
import { sendPacket } from './agreements/service.js';
import { shiftsWithAttendance, pullNext, updateItem } from './workforce.routes.js';

const P = (req: Request) => req.principal!;
const INVITE_HOURS = 72;

export const portalRouter = Router();
portalRouter.use('/portal', requireTenant);

// ═════════ Staff side ═════════
portalRouter.post('/portal/invites', requirePerm('portal.manage'), ah(async (req, res) => {
  const b = z.object({ lead_id: z.string().uuid() }).parse(req.body); const p = P(req);
  const base = `${req.protocol}://${req.get('host')}`;
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const lead = (await db.query(`SELECT * FROM leads WHERE id = $1`, [b.lead_id])).rows[0];
    if (!lead) throw notFound('Lead not found');
    if (!lead.email) throw badRequest('The lead needs an email address to receive portal access');
    let pc = (await db.query(`SELECT * FROM portal_customers WHERE lead_id = $1`, [lead.id])).rows[0];
    if (!pc) {
      const role = (await db.query(`SELECT id FROM roles WHERE tenant_id = $1 AND key = 'customer'`, [p.tenantId])).rows[0];
      if (!role) throw new AppError(500, 'role_missing', 'Customer role missing for tenant');
      await db.query('SAVEPOINT cu');
      let u: { id: string };
      try {
        u = (await db.query(`INSERT INTO users (tenant_id, email, phone, display_name, password_hash, status) VALUES ($1,$2,$3,$4,$5,'active') RETURNING id`,
          [p.tenantId, lead.email, lead.phone, `${lead.first_name} ${lead.last_name}`.trim(), await hashPassword(randomToken(32))])).rows[0];
      } catch (x: any) { await db.query('ROLLBACK TO SAVEPOINT cu'); if (x.code === '23505') throw new AppError(409, 'email_in_use', 'An account with this email already exists'); throw x; }
      await db.query(`INSERT INTO user_roles (user_id, role_id, tenant_id) VALUES ($1,$2,$3)`, [u.id, role.id, p.tenantId]);
      pc = (await db.query(`INSERT INTO portal_customers (user_id, tenant_id, lead_id) VALUES ($1,$2,$3) RETURNING *`, [u.id, p.tenantId, lead.id])).rows[0];
    }
    const token = randomToken(32);
    await db.query(`UPDATE portal_invites SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [pc.user_id]);
    await db.query(`INSERT INTO portal_invites (tenant_id, user_id, token_hash, expires_at, created_by) VALUES ($1,$2,$3, now() + make_interval(hours => $4), $5)`, [p.tenantId, pc.user_id, sha256(token), INVITE_HOURS, p.userId]);
    const link = `${base}/portal/activate/${token}`;
    await db.query(`INSERT INTO outbox_messages (tenant_id, channel, recipient, subject, body_enc, delivery_status) VALUES ($1,'email',$2,'Your secure client portal',$3,$4)`,
      [p.tenantId, lead.email, encrypt(`Activate your secure client portal: ${link} (expires in ${INVITE_HOURS} hours).`, `outbox:${lead.email}`), config.EXTERNAL_DELIVERY_ENABLED ? 'queued_external' : 'held_local']);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'portal.customer.invited', targetType: 'lead', targetId: lead.id });
    return { activation_link: link, expires_in_hours: INVITE_HOURS, delivery: config.EXTERNAL_DELIVERY_ENABLED ? 'queued_external' : 'held_local' };
  }));
}));
portalRouter.get('/portal/messages', requirePerm('portal.manage'), ah(async (req, res) => {
  const q = z.object({ lead_id: z.string().uuid().optional() }).parse(req.query);
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(
    `SELECT m.*, l.first_name, l.last_name FROM portal_messages m JOIN leads l ON l.id = m.lead_id WHERE ($1::uuid IS NULL OR m.lead_id = $1) ORDER BY m.created_at DESC LIMIT 300`, [q.lead_id ?? null])).rows));
}));
portalRouter.post('/portal/messages', requirePerm('portal.manage'), ah(async (req, res) => {
  const b = z.object({ lead_id: z.string().uuid(), body: z.string().min(1).max(5000) }).parse(req.body); const p = P(req);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    if (!(await db.query(`SELECT 1 FROM leads WHERE id = $1`, [b.lead_id])).rowCount) throw notFound('Lead not found');
    const m = (await db.query(`INSERT INTO portal_messages (tenant_id, lead_id, direction, sender_user_id, body) VALUES ($1,$2,'to_customer',$3,$4) RETURNING *`, [p.tenantId, b.lead_id, p.userId, b.body])).rows[0];
    await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_id) VALUES ($1,'lead',$2,'note',$3,$4)`, [p.tenantId, b.lead_id, `Portal message sent: ${b.body.slice(0, 120)}`, p.userId]);
    return m;
  }));
}));

// ═════════ Public: activate an invite (one-time) ═════════
export const portalPublicRouter = Router();
portalPublicRouter.use(rateLimit({ windowMs: 60_000, max: 20 }));
portalPublicRouter.post('/:token', ah(async (req, res) => {
  const b = z.object({ password: z.string().min(1).max(200) }).parse(req.body);
  validatePasswordStrength(b.password);
  const hash = await hashPassword(b.password);
  const out = await withPlatform(async (db) => {
    const inv = (await db.query(`SELECT * FROM portal_invites WHERE token_hash = $1 FOR UPDATE`, [sha256(String(req.params.token))])).rows[0];
    if (!inv || inv.used_at || new Date(inv.expires_at) <= new Date()) return null;
    await db.query(`UPDATE portal_invites SET used_at = now() WHERE id = $1`, [inv.id]);
    await db.query(`UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1`, [inv.user_id, hash]);
    await audit(db, { tenantId: inv.tenant_id, actorType: 'user', actorId: inv.user_id, action: 'portal.customer.activated', targetType: 'user', targetId: inv.user_id });
    return (await db.query(`SELECT email FROM users WHERE id = $1`, [inv.user_id])).rows[0];
  });
  if (!out) throw unauthorized('This activation link is invalid, expired or already used');
  res.json({ ok: true, email: out.email });
}));

// ═════════ Customer portal ═════════
async function myLead(db: Db, userId: string) {
  const pc = (await db.query(`SELECT lead_id FROM portal_customers WHERE user_id = $1`, [userId])).rows[0];
  if (!pc) throw forbidden('No client record is linked to this account');
  return pc.lead_id as string;
}
portalRouter.get('/portal/customer/me', requirePerm('portal.customer'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const leadId = await myLead(db, P(req).userId);
    const l = (await db.query(`SELECT l.id, l.first_name, l.last_name, l.email, l.phone, l.status, l.stage, l.created_at, b.name business_name, b.disclosures FROM leads l LEFT JOIN businesses b ON b.id = l.business_id WHERE l.id = $1`, [leadId])).rows[0];
    const tenant = (await db.query(`SELECT name FROM tenants`)).rows[0];
    const unread = (await db.query(`SELECT count(*)::int n FROM portal_messages WHERE lead_id = $1 AND direction = 'to_customer' AND read_at IS NULL`, [leadId])).rows[0].n;
    return { client: l, company: tenant.name, unread_messages: unread };
  }));
}));
portalRouter.get('/portal/customer/agreements', requirePerm('portal.customer'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const leadId = await myLead(db, P(req).userId);
    return (await db.query(`SELECT p.id, p.title, p.status, p.sent_at, p.completed_at, p.signed_sha256, (SELECT s.signed_at FROM agreement_signers s WHERE s.packet_id = p.id AND s.role = 'client') client_signed_at
      FROM agreement_packets p WHERE p.lead_id = $1 AND p.status <> 'draft' ORDER BY p.created_at DESC`, [leadId])).rows;
  }));
}));
/** Signed-in customers can open a fresh one-time signing link for their own pending agreement. */
portalRouter.post('/portal/customer/agreements/:id/sign', requirePerm('portal.customer'), ah(async (req, res) => {
  const base = `${req.protocol}://${req.get('host')}`;
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const leadId = await myLead(db, P(req).userId);
    const pk = (await db.query(`SELECT p.*, (SELECT s.signed_at FROM agreement_signers s WHERE s.packet_id = p.id AND s.role = 'client') client_signed_at FROM agreement_packets p WHERE p.id = $1 AND p.lead_id = $2`, [req.params.id, leadId])).rows[0];
    if (!pk) throw notFound('Agreement not found');
    if (pk.client_signed_at || !['sent', 'viewed', 'partially_signed'].includes(pk.status)) throw new AppError(409, 'not_signable', 'This agreement is not awaiting your signature');
    const r = await sendPacket(db, P(req), pk.id, base);
    return { signing_link: r.signing_link };
  }));
}));
portalRouter.get('/portal/customer/agreements/:id/signed.pdf', requirePerm('portal.customer'), ah(async (req, res) => {
  const { buf, row } = await withTenant(P(req).tenantId!, async (db) => {
    const leadId = await myLead(db, P(req).userId);
    const pk = (await db.query(`SELECT signed_document_id FROM agreement_packets WHERE id = $1 AND lead_id = $2 AND status = 'completed'`, [req.params.id, leadId])).rows[0];
    if (!pk) throw notFound('Signed agreement not found');
    await audit(db, { tenantId: P(req).tenantId, actorType: 'user', actorId: P(req).userId, action: 'portal.customer.agreement_downloaded', targetType: 'agreement_packet', targetId: req.params.id });
    return readDocument(db, pk.signed_document_id);
  });
  res.type('application/pdf').attachment(row.name).send(buf);
}));
portalRouter.get('/portal/customer/documents', requirePerm('portal.customer'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const leadId = await myLead(db, P(req).userId);
    return (await db.query(`SELECT id, name, category, size_bytes, version, created_at FROM documents WHERE related_type = 'lead' AND related_id = $1 AND category IN ('client_upload','shared_with_client') ORDER BY created_at DESC`, [leadId])).rows;
  }));
}));
portalRouter.post('/portal/customer/documents', requirePerm('portal.customer'), ah(async (req, res) => {
  const b = z.object({ name: z.string().min(1).max(200).regex(/^[^/\\]+$/), mime: z.enum(['application/pdf', 'image/png', 'image/jpeg', 'image/heic']), content_base64: z.string().max(14_000_000) }).parse(req.body);
  const buf = Buffer.from(b.content_base64, 'base64');
  if (!buf.length || buf.length > 10 * 1024 * 1024) throw badRequest('File must be between 1 byte and 10 MB');
  const magic = buf.subarray(0, 4).toString('hex');
  const okMagic = (b.mime === 'application/pdf' && magic.startsWith('25504446')) || (b.mime === 'image/png' && magic === '89504e47') || (b.mime === 'image/jpeg' && magic.startsWith('ffd8ff')) || b.mime === 'image/heic';
  if (!okMagic) throw badRequest('File content does not match its type');
  res.status(201).json(await withTenant(P(req).tenantId!, async (db) => {
    const leadId = await myLead(db, P(req).userId);
    const d = await storeDocument(db, P(req).tenantId!, { name: b.name, mime: b.mime, buf, category: 'client_upload', related_type: 'lead', related_id: leadId, uploaded_by: P(req).userId });
    await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_type, actor_id) VALUES ($1,'lead',$2,'system',$3,'user',$4)`, [P(req).tenantId, leadId, `Client uploaded document: ${b.name}`, P(req).userId]);
    bus.publish({ tenantId: P(req).tenantId, type: 'portal.upload', payload: {} });
    return d;
  }));
}));
// Customer applications: only cases linked to the customer's own lead. Field values shown; staff notes never shown.
portalRouter.get('/portal/customer/cases', requirePerm('portal.customer'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const leadId = await myLead(db, P(req).userId);
    const cases = (await db.query(`SELECT c.id, c.case_number, c.title, c.status, c.decision, c.created_at, c.updated_at, t.name type_name, t.fields, c.data
      FROM cases c JOIN case_types t ON t.id = c.case_type_id WHERE c.lead_id = $1 ORDER BY c.created_at DESC`, [leadId])).rows;
    for (const c of cases) c.timeline = (await db.query(`SELECT kind, to_status, created_at FROM case_events WHERE case_id = $1 AND kind IN ('created','status_change','decision','customer_upload','document') ORDER BY id`, [c.id])).rows;
    return cases;
  }));
}));
portalRouter.post('/portal/customer/cases/:id/documents', requirePerm('portal.customer'), ah(async (req, res) => {
  const b = z.object({ name: z.string().min(1).max(200).regex(/^[^/\\]+$/), mime: z.string().max(100), content_base64: z.string().max(14_000_000) }).parse(req.body);
  const { checkUpload } = await import('./cases.routes.js');
  const buf = checkUpload(b.name, b.mime, b.content_base64);
  res.status(201).json(await withTenant(P(req).tenantId!, async (db) => {
    const leadId = await myLead(db, P(req).userId);
    const c = (await db.query(`SELECT id, status FROM cases WHERE id = $1 AND lead_id = $2`, [req.params.id, leadId])).rows[0];
    if (!c) throw notFound('Application not found');                    // another customer's case is indistinguishable from a missing one
    if (['withdrawn', 'closed'].includes(c.status)) throw badRequest('This application is closed');
    const d = await storeDocument(db, P(req).tenantId!, { name: b.name, mime: b.mime, buf, category: 'client_upload', related_type: 'case', related_id: c.id, uploaded_by: P(req).userId });
    await db.query(`INSERT INTO case_events (tenant_id, case_id, kind, body, detail, actor_type, actor_id) VALUES ($1,$2,'customer_upload',$3,$4,'customer',$5)`, [P(req).tenantId, c.id, b.name, JSON.stringify({ document_id: d.id }), P(req).userId]);
    bus.publish({ tenantId: P(req).tenantId, type: 'portal.upload', payload: { case: true } });
    return d;
  }));
}));
// Profile management: the customer can keep their phone number current (e-mail is the login identity and changes via staff).
portalRouter.patch('/portal/customer/profile', requirePerm('portal.customer'), ah(async (req, res) => {
  const b = z.object({ phone: z.string().regex(/^\+?[0-9 ()-]{7,20}$/, 'Enter a valid phone number') }).parse(req.body);
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const leadId = await myLead(db, P(req).userId);
    await db.query(`UPDATE leads SET phone = $2, updated_at = now() WHERE id = $1`, [leadId, b.phone]);
    await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_type, actor_id) VALUES ($1,'lead',$2,'system','Client updated their phone number in the portal','user',$3)`, [P(req).tenantId, leadId, P(req).userId]);
    await audit(db, { tenantId: P(req).tenantId, actorType: 'user', actorId: P(req).userId, action: 'portal.profile.updated', targetType: 'lead', targetId: leadId });
    return { ok: true };
  }));
}));
portalRouter.get('/portal/customer/messages', requirePerm('portal.customer'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const leadId = await myLead(db, P(req).userId);
    await db.query(`UPDATE portal_messages SET read_at = now() WHERE lead_id = $1 AND direction = 'to_customer' AND read_at IS NULL`, [leadId]);
    return (await db.query(`SELECT id, direction, body, created_at FROM portal_messages WHERE lead_id = $1 ORDER BY created_at`, [leadId])).rows;
  }));
}));
portalRouter.post('/portal/customer/messages', requirePerm('portal.customer'), ah(async (req, res) => {
  const b = z.object({ body: z.string().min(1).max(5000) }).parse(req.body);
  res.status(201).json(await withTenant(P(req).tenantId!, async (db) => {
    const leadId = await myLead(db, P(req).userId);
    const m = (await db.query(`INSERT INTO portal_messages (tenant_id, lead_id, direction, sender_user_id, body) VALUES ($1,$2,'from_customer',$3,$4) RETURNING id, direction, body, created_at`, [P(req).tenantId, leadId, P(req).userId, b.body])).rows[0];
    await db.query(`INSERT INTO tasks (tenant_id, title, related_type, related_id, created_by_type, created_by) VALUES ($1,$2,'lead',$3,'system','portal')`, [P(req).tenantId, `Reply to client portal message`, leadId]);
    bus.publish({ tenantId: P(req).tenantId, type: 'portal.message', payload: {} });
    return m;
  }));
}));

// ═════════ Employee portal ═════════
async function myEmployee(db: Db, userId: string) {
  const e = (await db.query(`SELECT * FROM employees WHERE user_id = $1 AND status = 'active'`, [userId])).rows[0];
  if (!e) throw forbidden('No active employee record is linked to your account');
  return e;
}
portalRouter.get('/portal/employee/me', requirePerm('portal.employee'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    // Not being linked to an employee record is a normal state (e.g. owners, administrators), not an error.
    const linked = (await db.query(`SELECT 1 FROM employees WHERE user_id = $1 AND status = 'active'`, [P(req).userId])).rowCount;
    if (!linked) return { linked: false };
    const e = await myEmployee(db, P(req).userId);
    const now = new Date(); const in14 = new Date(Date.now() + 14 * 864e5); const ago7 = new Date(Date.now() - 7 * 864e5);
    return {
      linked: true,
      employee: e,
      open_entry: (await db.query(`SELECT * FROM time_entries WHERE employee_id = $1 AND clock_out IS NULL`, [e.id])).rows[0] ?? null,
      shifts: await shiftsWithAttendance(db, { employeeId: e.id, from: ago7.toISOString(), to: in14.toISOString() }),
      time_entries: (await db.query(`SELECT * FROM time_entries WHERE employee_id = $1 ORDER BY clock_in DESC LIMIT 30`, [e.id])).rows,
      queue_items: (await db.query(`SELECT i.*, w.name queue_name, c.name client_name, (i.due_at < now()) sla_breached FROM queue_items i JOIN work_queues w ON w.id = i.queue_id JOIN bpo_clients c ON c.id = i.client_id WHERE i.assigned_employee_id = $1 AND i.status <> 'resolved' ORDER BY i.priority, i.created_at`, [e.id])).rows,
      qa: (await db.query(`SELECT q.id, q.score, q.criteria, q.comments, q.coaching_notes, q.acknowledged_at, q.created_at FROM qa_scorecards q WHERE q.employee_id = $1 ORDER BY q.created_at DESC LIMIT 20`, [e.id])).rows,
      tasks: (await db.query(`SELECT id, title, status, due_at FROM tasks WHERE assignee_user_id = $1 AND status IN ('open','in_progress') ORDER BY due_at NULLS LAST`, [P(req).userId])).rows,
      now: now.toISOString(),
    };
  }));
}));
portalRouter.post('/portal/employee/clock-in', requirePerm('portal.employee'), ah(async (req, res) => {
  res.status(201).json(await withTenant(P(req).tenantId!, async (db) => {
    const e = await myEmployee(db, P(req).userId);
    const shift = (await db.query(`SELECT id FROM shifts WHERE employee_id = $1 AND status = 'scheduled' AND starts_at - interval '30 minutes' <= now() AND ends_at >= now() ORDER BY starts_at LIMIT 1`, [e.id])).rows[0];
    await db.query('SAVEPOINT ci');
    try {
      const t = (await db.query(`INSERT INTO time_entries (tenant_id, employee_id, shift_id, source, ip) VALUES ($1,$2,$3,'portal',$4) RETURNING *`, [P(req).tenantId, e.id, shift?.id ?? null, req.ip ?? ''])).rows[0];
      await audit(db, { tenantId: P(req).tenantId, actorType: 'user', actorId: P(req).userId, action: 'workforce.clock_in', targetType: 'time_entry', targetId: t.id });
      bus.publish({ tenantId: P(req).tenantId, type: 'workforce.clock', payload: { action: 'in' } });
      return t;
    } catch (x: any) { await db.query('ROLLBACK TO SAVEPOINT ci'); if (x.code === '23505') throw new AppError(409, 'already_clocked_in', 'You are already clocked in'); throw x; }
  }));
}));
portalRouter.post('/portal/employee/clock-out', requirePerm('portal.employee'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const e = await myEmployee(db, P(req).userId);
    const t = (await db.query(`UPDATE time_entries SET clock_out = greatest(now(), clock_in + interval '1 second') WHERE employee_id = $1 AND clock_out IS NULL RETURNING *`, [e.id])).rows[0];
    if (!t) throw new AppError(409, 'not_clocked_in', 'You are not clocked in');
    await audit(db, { tenantId: P(req).tenantId, actorType: 'user', actorId: P(req).userId, action: 'workforce.clock_out', targetType: 'time_entry', targetId: t.id });
    return t;
  }));
}));
portalRouter.post('/portal/employee/queue/next', requirePerm('portal.employee', 'bpo.work'), ah(async (req, res) => {
  const b = z.object({ queue_id: z.string().uuid().optional() }).parse(req.body ?? {});
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const e = await myEmployee(db, P(req).userId);
    const open = (await db.query(`SELECT count(*)::int n FROM time_entries WHERE employee_id = $1 AND clock_out IS NULL`, [e.id])).rows[0].n;
    if (!open) throw new AppError(409, 'not_clocked_in', 'Clock in before taking work');
    return (await pullNext(db, P(req).tenantId!, e.id, b.queue_id ?? null, P(req).userId)) ?? { empty: true };
  }));
}));
portalRouter.post('/portal/employee/queue/:id/status', requirePerm('portal.employee', 'bpo.work'), ah(async (req, res) => {
  const b = z.object({ status: z.enum(['in_progress', 'escalated', 'resolved']), disposition: z.string().max(80).optional(), notes: z.string().max(2000).optional() }).parse(req.body);
  res.json(await withTenant(P(req).tenantId!, async (db) => { const e = await myEmployee(db, P(req).userId); return updateItem(db, P(req).tenantId!, req.params.id, b, P(req).userId, e.id); }));
}));
portalRouter.post('/portal/employee/qa/:id/acknowledge', requirePerm('portal.employee'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const e = await myEmployee(db, P(req).userId);
    const r = (await db.query(`UPDATE qa_scorecards SET acknowledged_at = coalesce(acknowledged_at, now()) WHERE id = $1 AND employee_id = $2 RETURNING id, acknowledged_at`, [req.params.id, e.id])).rows[0];
    if (!r) throw notFound('Scorecard not found');
    return r;
  }));
}));
