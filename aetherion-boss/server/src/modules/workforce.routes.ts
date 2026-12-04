/** Workforce Assurance (employees, schedules, availability, attendance, QA) and BPO operations (clients, campaigns, queues). */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { ah, AppError, badRequest, forbidden, notFound } from '../lib/errors.js';
import { requirePerm, requireTenant } from '../auth/service.js';
import { withTenant, type Db } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { bus } from '../events/bus.js';

export const workforceRouter = Router();
workforceRouter.use(['/workforce', '/bpo'], requireTenant);
const P = (req: Request) => req.principal!;
const LATE_GRACE_MIN = 5;

// ═════════ Employees ═════════
workforceRouter.get('/workforce/employees', requirePerm('workforce.read'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(
    `SELECT e.*, u.email login_email, s.full_name supervisor_name, b.name business_name, t.name team_name
       FROM employees e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN employees s ON s.id = e.supervisor_employee_id
       LEFT JOIN businesses b ON b.id = e.business_id LEFT JOIN teams t ON t.id = e.team_id ORDER BY e.full_name`)).rows));
}));
const employeeIn = z.object({ full_name: z.string().min(2).max(120), email: z.string().email().optional(), title: z.string().max(80).optional(),
  employment_type: z.enum(['full_time', 'part_time', 'contractor', 'agent']).default('full_time'), user_id: z.string().uuid().optional(),
  business_id: z.string().uuid().optional(), team_id: z.string().uuid().optional(), supervisor_employee_id: z.string().uuid().optional(), hire_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
workforceRouter.post('/workforce/employees', requirePerm('workforce.manage'), ah(async (req, res) => {
  const b = employeeIn.parse(req.body); const p = P(req);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    if (b.user_id && !(await db.query(`SELECT 1 FROM users WHERE id = $1`, [b.user_id])).rowCount) throw badRequest('User not in this tenant');
    const e = (await db.query(`INSERT INTO employees (tenant_id, user_id, business_id, team_id, supervisor_employee_id, full_name, email, title, employment_type, hire_date)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, [p.tenantId, b.user_id ?? null, b.business_id ?? null, b.team_id ?? null, b.supervisor_employee_id ?? null, b.full_name, b.email ?? null, b.title ?? null, b.employment_type, b.hire_date ?? null])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'workforce.employee.created', targetType: 'employee', targetId: e.id });
    return e;
  }));
}));
workforceRouter.patch('/workforce/employees/:id', requirePerm('workforce.manage'), ah(async (req, res) => {
  const b = z.object({ status: z.enum(['active', 'inactive']).optional(), title: z.string().max(80).optional(), team_id: z.string().uuid().nullable().optional(), supervisor_employee_id: z.string().uuid().nullable().optional() }).parse(req.body);
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const sets = Object.entries(b).filter(([, v]) => v !== undefined);
    if (!sets.length) throw badRequest('Nothing to change');
    const r = (await db.query(`UPDATE employees SET ${sets.map(([k], i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [req.params.id, ...sets.map(([, v]) => v)])).rows[0];
    if (!r) throw notFound('Employee not found');
    return r;
  }));
}));
workforceRouter.put('/workforce/employees/:id/availability', requirePerm('workforce.manage'), ah(async (req, res) => {
  const slots = z.array(z.object({ weekday: z.number().int().min(0).max(6), start_time: z.string().regex(/^\d{2}:\d{2}$/), end_time: z.string().regex(/^\d{2}:\d{2}$/) })).max(28).parse(req.body?.slots);
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    if (!(await db.query(`SELECT 1 FROM employees WHERE id = $1`, [req.params.id])).rowCount) throw notFound('Employee not found');
    await db.query(`DELETE FROM availability WHERE employee_id = $1`, [req.params.id]);
    for (const s of slots) await db.query(`INSERT INTO availability (tenant_id, employee_id, weekday, start_time, end_time) VALUES ($1,$2,$3,$4,$5)`, [P(req).tenantId, req.params.id, s.weekday, s.start_time, s.end_time]);
    return (await db.query(`SELECT weekday, start_time, end_time FROM availability WHERE employee_id = $1 ORDER BY weekday, start_time`, [req.params.id])).rows;
  }));
}));

// ═════════ Schedules ═════════
workforceRouter.get('/workforce/shifts', requirePerm('workforce.read'), ah(async (req, res) => {
  const q = z.object({ from: z.string().datetime().optional(), to: z.string().datetime().optional(), employee_id: z.string().uuid().optional() }).parse(req.query);
  res.json(await withTenant(P(req).tenantId!, (db) => shiftsWithAttendance(db, { from: q.from, to: q.to, employeeId: q.employee_id })));
}));
const shiftIn = z.object({ employee_id: z.string().uuid(), starts_at: z.string().datetime(), ends_at: z.string().datetime(), position: z.string().max(80).optional(), notes: z.string().max(500).optional(), allow_outside_availability: z.boolean().default(false) });
workforceRouter.post('/workforce/shifts', requirePerm('workforce.manage'), ah(async (req, res) => {
  const b = shiftIn.parse(req.body); const p = P(req);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const emp = (await db.query(`SELECT * FROM employees WHERE id = $1`, [b.employee_id])).rows[0];
    if (!emp) throw notFound('Employee not found');
    if (emp.status !== 'active') throw badRequest('Employee is inactive');
    // Availability check (warn-by-default: requires explicit override)
    const av = (await db.query(`SELECT weekday, start_time, end_time FROM availability WHERE employee_id = $1`, [b.employee_id])).rows;
    if (av.length && !b.allow_outside_availability) {
      const s = new Date(b.starts_at), e = new Date(b.ends_at);
      const hm = (d: Date) => d.toISOString().slice(11, 16);
      const ok = av.some((a) => a.weekday === s.getUTCDay() && hm(s) >= String(a.start_time).slice(0, 5) && hm(e) <= String(a.end_time).slice(0, 5) && s.toISOString().slice(0, 10) === e.toISOString().slice(0, 10));
      if (!ok) throw new AppError(409, 'outside_availability', 'Shift is outside the employee\'s stated availability (times are UTC); resend with allow_outside_availability to confirm');
    }
    await db.query('SAVEPOINT shift');
    try {
      const r = (await db.query(`INSERT INTO shifts (tenant_id, employee_id, starts_at, ends_at, position, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [p.tenantId, b.employee_id, b.starts_at, b.ends_at, b.position ?? null, b.notes ?? null, p.userId])).rows[0];
      await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'workforce.shift.scheduled', targetType: 'shift', targetId: r.id });
      bus.publish({ tenantId: p.tenantId, type: 'workforce.shift', payload: { action: 'scheduled' } });
      return r;
    } catch (e: any) {
      await db.query('ROLLBACK TO SAVEPOINT shift');
      if (e.code === '23P01') throw new AppError(409, 'shift_overlap', 'This employee already has an overlapping shift');
      if (e.code === '23514') throw badRequest('Shift must end after it starts and be at most 16 hours');
      throw e;
    }
  }));
}));
workforceRouter.post('/workforce/shifts/:id/cancel', requirePerm('workforce.manage'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const r = (await db.query(`UPDATE shifts SET status = 'cancelled' WHERE id = $1 AND status = 'scheduled' RETURNING *`, [req.params.id])).rows[0];
    if (!r) throw notFound('Scheduled shift not found');
    return r;
  }));
}));

/** Attendance is computed from real time entries: on_time / late / absent / in_progress / upcoming. */
export async function shiftsWithAttendance(db: Db, f: { from?: string; to?: string; employeeId?: string }) {
  const rows = (await db.query(
    `SELECT s.*, e.full_name employee_name,
            (SELECT json_build_object('id', t.id, 'clock_in', t.clock_in, 'clock_out', t.clock_out) FROM time_entries t
              WHERE t.employee_id = s.employee_id AND t.clock_in < s.ends_at AND coalesce(t.clock_out, now()) > s.starts_at - interval '30 minutes'
              ORDER BY t.clock_in LIMIT 1) entry
       FROM shifts s JOIN employees e ON e.id = s.employee_id
      WHERE s.status = 'scheduled' AND ($1::timestamptz IS NULL OR s.ends_at >= $1) AND ($2::timestamptz IS NULL OR s.starts_at <= $2) AND ($3::uuid IS NULL OR s.employee_id = $3)
      ORDER BY s.starts_at LIMIT 500`, [f.from ?? null, f.to ?? null, f.employeeId ?? null])).rows;
  const now = Date.now();
  return rows.map((s) => {
    const start = new Date(s.starts_at).getTime(), end = new Date(s.ends_at).getTime();
    let attendance: string;
    if (s.entry) attendance = new Date(s.entry.clock_in).getTime() > start + LATE_GRACE_MIN * 60_000 ? 'late' : 'on_time';
    else attendance = now < start ? 'upcoming' : now <= end ? 'not_clocked_in' : 'absent';
    return { ...s, attendance };
  });
}

workforceRouter.get('/workforce/attendance', requirePerm('workforce.read'), ah(async (req, res) => {
  const q = z.object({ from: z.string().datetime(), to: z.string().datetime() }).parse(req.query);
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const shifts = await shiftsWithAttendance(db, { from: q.from, to: q.to });
    const by: Record<string, any> = {};
    for (const s of shifts) {
      const k = s.employee_id; by[k] ??= { employee_id: k, employee_name: s.employee_name, shifts: 0, on_time: 0, late: 0, absent: 0, scheduled_hours: 0 };
      by[k].shifts++; by[k].scheduled_hours += (new Date(s.ends_at).getTime() - new Date(s.starts_at).getTime()) / 3.6e6;
      if (s.attendance in by[k]) by[k][s.attendance]++;
    }
    const worked = (await db.query(`SELECT employee_id, round(sum(extract(epoch FROM (coalesce(clock_out, now()) - clock_in)))/3600.0, 2)::float hours FROM time_entries WHERE clock_in >= $1 AND clock_in <= $2 GROUP BY 1`, [q.from, q.to])).rows;
    return Object.values(by).map((r: any) => ({ ...r, scheduled_hours: Math.round(r.scheduled_hours * 100) / 100, worked_hours: worked.find((w) => w.employee_id === r.employee_id)?.hours ?? 0 }));
  }));
}));
workforceRouter.get('/workforce/time-entries', requirePerm('workforce.read'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(`SELECT t.*, e.full_name employee_name FROM time_entries t JOIN employees e ON e.id = t.employee_id ORDER BY t.clock_in DESC LIMIT 300`)).rows));
}));
/** Supervisor correction (audited). Employees clock themselves in through the employee portal. */
workforceRouter.post('/workforce/time-entries', requirePerm('workforce.manage'), ah(async (req, res) => {
  const b = z.object({ employee_id: z.string().uuid(), clock_in: z.string().datetime(), clock_out: z.string().datetime(), note: z.string().min(3).max(300) }).parse(req.body); const p = P(req);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const r = (await db.query(`INSERT INTO time_entries (tenant_id, employee_id, clock_in, clock_out, source, note, approved_by) VALUES ($1,$2,$3,$4,'supervisor',$5,$6) RETURNING *`, [p.tenantId, b.employee_id, b.clock_in, b.clock_out, b.note, p.userId])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'workforce.time.corrected', targetType: 'time_entry', targetId: r.id, detail: { note: b.note } });
    return r;
  }));
}));

// ═════════ QA scorecards ═════════
const qaIn = z.object({ employee_id: z.string().uuid(), client_id: z.string().uuid().optional(), queue_item_id: z.string().uuid().optional(),
  criteria: z.array(z.object({ name: z.string().min(1).max(80), weight: z.number().positive().max(100), score: z.number().min(0).max(100) })).min(1).max(20),
  comments: z.string().max(2000).optional(), coaching_notes: z.string().max(2000).optional() });
workforceRouter.post('/workforce/qa', requirePerm('workforce.manage'), ah(async (req, res) => {
  const b = qaIn.parse(req.body); const p = P(req);
  const total = b.criteria.reduce((s, c) => s + c.weight, 0);
  const score = Math.round((b.criteria.reduce((s, c) => s + c.score * c.weight, 0) / total) * 100) / 100;   // transparent weighted average
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const r = (await db.query(`INSERT INTO qa_scorecards (tenant_id, employee_id, client_id, queue_item_id, evaluator_user_id, criteria, score, comments, coaching_notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [p.tenantId, b.employee_id, b.client_id ?? null, b.queue_item_id ?? null, p.userId, JSON.stringify(b.criteria), score, b.comments ?? null, b.coaching_notes ?? null])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'workforce.qa.scored', targetType: 'employee', targetId: b.employee_id, detail: { score } });
    return r;
  }));
}));
workforceRouter.get('/workforce/qa', requirePerm('workforce.read'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(`SELECT q.*, e.full_name employee_name, c.name client_name FROM qa_scorecards q JOIN employees e ON e.id = q.employee_id LEFT JOIN bpo_clients c ON c.id = q.client_id ORDER BY q.created_at DESC LIMIT 300`)).rows));
}));

// ═════════ BPO ═════════
workforceRouter.get('/bpo/clients', requirePerm('bpo.read'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(
    `SELECT c.*, (SELECT count(*)::int FROM work_queues w WHERE w.client_id = c.id) queues,
            (SELECT count(*)::int FROM queue_items i WHERE i.client_id = c.id AND i.status <> 'resolved') open_items FROM bpo_clients c ORDER BY c.name`)).rows));
}));
workforceRouter.post('/bpo/clients', requirePerm('bpo.manage'), ah(async (req, res) => {
  const b = z.object({ name: z.string().min(2).max(120), default_sla_minutes: z.number().int().positive().max(100000).default(60) }).parse(req.body); const p = P(req);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const r = (await db.query(`INSERT INTO bpo_clients (tenant_id, name, default_sla_minutes) VALUES ($1,$2,$3) RETURNING *`, [p.tenantId, b.name, b.default_sla_minutes])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'bpo.client.created', targetType: 'bpo_client', targetId: r.id });
    return r;
  }));
}));
workforceRouter.post('/bpo/clients/:id/users', requirePerm('bpo.manage', 'users.manage'), ah(async (req, res) => {
  const b = z.object({ user_id: z.string().uuid() }).parse(req.body); const p = P(req);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const roles = (await db.query(`SELECT r.key FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1`, [b.user_id])).rows.map((x) => x.key);
    if (!roles.includes('bpo_client')) throw badRequest('User must have the BPO client role');
    await db.query(`INSERT INTO bpo_client_users (user_id, client_id, tenant_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [b.user_id, req.params.id, p.tenantId]);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'access.bpo_client.linked', targetType: 'bpo_client', targetId: req.params.id, detail: { user_id: b.user_id } });
    return { ok: true };
  }));
}));
workforceRouter.post('/bpo/campaigns', requirePerm('bpo.manage'), ah(async (req, res) => {
  const b = z.object({ client_id: z.string().uuid(), name: z.string().min(2).max(120), channel: z.enum(['voice', 'chat', 'email', 'sms', 'back_office']).default('voice') }).parse(req.body);
  res.status(201).json(await withTenant(P(req).tenantId!, async (db) => (await db.query(`INSERT INTO bpo_campaigns (tenant_id, client_id, name, channel) VALUES ($1,$2,$3,$4) RETURNING *`, [P(req).tenantId, b.client_id, b.name, b.channel])).rows[0]));
}));
workforceRouter.get('/bpo/queues', requirePerm('bpo.read'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(
    `SELECT w.*, c.name client_name, cp.name campaign_name,
            count(i.*) FILTER (WHERE i.status <> 'resolved')::int open,
            count(i.*) FILTER (WHERE i.status <> 'resolved' AND i.due_at < now())::int breached,
            count(i.*) FILTER (WHERE i.status = 'new')::int waiting
       FROM work_queues w JOIN bpo_clients c ON c.id = w.client_id LEFT JOIN bpo_campaigns cp ON cp.id = w.campaign_id LEFT JOIN queue_items i ON i.queue_id = w.id
      GROUP BY w.id, c.name, cp.name ORDER BY c.name, w.name`)).rows));
}));
workforceRouter.post('/bpo/queues', requirePerm('bpo.manage'), ah(async (req, res) => {
  const b = z.object({ client_id: z.string().uuid(), campaign_id: z.string().uuid().optional(), name: z.string().min(2).max(120), sla_minutes: z.number().int().positive().max(100000).optional() }).parse(req.body);
  res.status(201).json(await withTenant(P(req).tenantId!, async (db) => {
    const c = (await db.query(`SELECT default_sla_minutes FROM bpo_clients WHERE id = $1`, [b.client_id])).rows[0];
    if (!c) throw notFound('Client not found');
    return (await db.query(`INSERT INTO work_queues (tenant_id, client_id, campaign_id, name, sla_minutes) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [P(req).tenantId, b.client_id, b.campaign_id ?? null, b.name, b.sla_minutes ?? c.default_sla_minutes])).rows[0];
  }));
}));
const itemIn = z.object({ subject: z.string().min(2).max(200), contact_name: z.string().max(120).optional(), contact_phone: z.string().max(30).optional(), contact_email: z.string().email().optional(), priority: z.number().int().min(1).max(5).default(3), notes: z.string().max(2000).optional() });
workforceRouter.post('/bpo/queues/:id/items', requirePerm('bpo.work'), ah(async (req, res) => {
  const b = itemIn.parse(req.body); const p = P(req);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const q = (await db.query(`SELECT * FROM work_queues WHERE id = $1`, [req.params.id])).rows[0];
    if (!q) throw notFound('Queue not found');
    const r = (await db.query(`INSERT INTO queue_items (tenant_id, queue_id, client_id, subject, contact_name, contact_phone, contact_email, priority, notes, due_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + make_interval(mins => $10)) RETURNING *`,
      [p.tenantId, q.id, q.client_id, b.subject, b.contact_name ?? null, b.contact_phone ?? null, b.contact_email ?? null, b.priority, b.notes ?? null, q.sla_minutes])).rows[0];
    await db.query(`INSERT INTO queue_item_events (tenant_id, item_id, event, actor_id) VALUES ($1,$2,'created',$3)`, [p.tenantId, r.id, p.userId]);
    bus.publish({ tenantId: p.tenantId, type: 'bpo.item', payload: { action: 'created', priority: b.priority } });
    return r;
  }));
}));
workforceRouter.get('/bpo/items', requirePerm('bpo.read'), ah(async (req, res) => {
  const q = z.object({ queue_id: z.string().uuid().optional(), status: z.string().optional() }).parse(req.query);
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(
    `SELECT i.*, e.full_name assignee_name, w.name queue_name, c.name client_name, (i.status <> 'resolved' AND i.due_at < now()) sla_breached
       FROM queue_items i JOIN work_queues w ON w.id = i.queue_id JOIN bpo_clients c ON c.id = i.client_id LEFT JOIN employees e ON e.id = i.assigned_employee_id
      WHERE ($1::uuid IS NULL OR i.queue_id = $1) AND ($2::text IS NULL OR i.status = $2) ORDER BY (i.status = 'resolved'), i.priority, i.created_at LIMIT 500`, [q.queue_id ?? null, q.status ?? null])).rows));
}));

/** Pull next: highest priority, oldest first; SKIP LOCKED so two agents never receive the same item. */
export async function pullNext(db: Db, tenantId: string, employeeId: string, queueId: string | null, actor: string) {
  const it = (await db.query(`SELECT id FROM queue_items WHERE status = 'new' AND ($1::uuid IS NULL OR queue_id = $1) ORDER BY priority, created_at FOR UPDATE SKIP LOCKED LIMIT 1`, [queueId])).rows[0];
  if (!it) return null;
  const r = (await db.query(`UPDATE queue_items SET status = 'assigned', assigned_employee_id = $2 WHERE id = $1 RETURNING *`, [it.id, employeeId])).rows[0];
  await db.query(`INSERT INTO queue_item_events (tenant_id, item_id, event, actor_id, detail) VALUES ($1,$2,'assigned',$3,$4)`, [tenantId, it.id, actor, JSON.stringify({ employee_id: employeeId, via: 'pull_next' })]);
  return r;
}
export async function updateItem(db: Db, tenantId: string, id: string, b: { status: string; disposition?: string; notes?: string }, actor: string, employeeId: string | null) {
  const cur = (await db.query(`SELECT * FROM queue_items WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('Item not found');
  if (employeeId && cur.assigned_employee_id !== employeeId) throw forbidden('This item is assigned to someone else');
  const allowed: Record<string, string[]> = { new: ['assigned'], assigned: ['in_progress', 'escalated', 'resolved'], in_progress: ['escalated', 'resolved'], escalated: ['in_progress', 'resolved'], resolved: [] };
  if (!allowed[cur.status].includes(b.status)) throw new AppError(422, 'invalid_transition', `Cannot move item from ${cur.status} to ${b.status}`);
  if (b.status === 'resolved' && !b.disposition) throw badRequest('A disposition is required to resolve');
  const r = (await db.query(`UPDATE queue_items SET status = $2, disposition = coalesce($3, disposition), notes = coalesce($4, notes),
       first_response_at = coalesce(first_response_at, CASE WHEN $2 IN ('in_progress','resolved','escalated') THEN now() END),
       resolved_at = CASE WHEN $2 = 'resolved' THEN now() ELSE resolved_at END WHERE id = $1 RETURNING *`, [id, b.status, b.disposition ?? null, b.notes ?? null])).rows[0];
  await db.query(`INSERT INTO queue_item_events (tenant_id, item_id, event, actor_id, detail) VALUES ($1,$2,$3,$4,$5)`, [tenantId, id, b.status, actor, JSON.stringify({ disposition: b.disposition })]);
  bus.publish({ tenantId, type: 'bpo.item', payload: { action: b.status } });
  return r;
}
workforceRouter.post('/bpo/items/:id/assign', requirePerm('bpo.manage'), ah(async (req, res) => {
  const b = z.object({ employee_id: z.string().uuid() }).parse(req.body);
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const r = (await db.query(`UPDATE queue_items SET status = 'assigned', assigned_employee_id = $2 WHERE id = $1 AND status IN ('new','assigned') RETURNING *`, [req.params.id, b.employee_id])).rows[0];
    if (!r) throw notFound('Assignable item not found');
    await db.query(`INSERT INTO queue_item_events (tenant_id, item_id, event, actor_id, detail) VALUES ($1,$2,'assigned',$3,$4)`, [P(req).tenantId, r.id, P(req).userId, JSON.stringify({ employee_id: b.employee_id, via: 'supervisor' })]);
    return r;
  }));
}));
workforceRouter.post('/bpo/items/:id/status', requirePerm('bpo.manage'), ah(async (req, res) => {
  const b = z.object({ status: z.enum(['in_progress', 'escalated', 'resolved']), disposition: z.string().max(80).optional(), notes: z.string().max(2000).optional() }).parse(req.body);
  res.json(await withTenant(P(req).tenantId!, (db) => updateItem(db, P(req).tenantId!, req.params.id, b, P(req).userId, null)));
}));

/** Client report: computed from stored items and scorecards only. */
export async function clientReport(db: Db, clientId: string) {
  const c = (await db.query(`SELECT id, name, status, default_sla_minutes FROM bpo_clients WHERE id = $1`, [clientId])).rows[0];
  if (!c) throw notFound('Client not found');
  const m = (await db.query(
    `SELECT count(*)::int total, count(*) FILTER (WHERE status = 'resolved')::int resolved, count(*) FILTER (WHERE status <> 'resolved')::int open,
            count(*) FILTER (WHERE status = 'escalated')::int escalated,
            count(*) FILTER (WHERE status = 'resolved' AND resolved_at <= due_at)::int resolved_within_sla,
            count(*) FILTER (WHERE status <> 'resolved' AND due_at < now())::int open_breached,
            round(avg(extract(epoch FROM resolved_at - created_at) / 60.0) FILTER (WHERE status = 'resolved'), 1)::float avg_resolution_minutes
       FROM queue_items WHERE client_id = $1`, [clientId])).rows[0];
  const qa = (await db.query(`SELECT round(avg(score), 1)::float avg_score, count(*)::int evaluations FROM qa_scorecards WHERE client_id = $1`, [clientId])).rows[0];
  const byDisposition = (await db.query(`SELECT coalesce(disposition,'—') disposition, count(*)::int n FROM queue_items WHERE client_id = $1 AND status = 'resolved' GROUP BY 1 ORDER BY 2 DESC`, [clientId])).rows;
  return { client: c, ...m, sla_compliance_pct: m.resolved ? Math.round((m.resolved_within_sla / m.resolved) * 1000) / 10 : null, qa, by_disposition: byDisposition, generated_at: new Date().toISOString() };
}
workforceRouter.get('/bpo/clients/:id/report', requirePerm('bpo.read'), ah(async (req, res) => res.json(await withTenant(P(req).tenantId!, (db) => clientReport(db, req.params.id)))));

// ═════════ BPO client view (bpo.client principals: own client only) ═════════
export const bpoClientRouter = Router();
async function myClients(db: Db, userId: string) { return (await db.query(`SELECT client_id FROM bpo_client_users WHERE user_id = $1`, [userId])).rows.map((r) => r.client_id as string); }
bpoClientRouter.get('/bpo-client/report', requireTenant, requirePerm('bpo.client'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const ids = await myClients(db, P(req).userId);
    if (!ids.length) throw forbidden('No client account is linked to this user');
    return Promise.all(ids.map((id) => clientReport(db, id)));
  }));
}));
bpoClientRouter.get('/bpo-client/items', requireTenant, requirePerm('bpo.client'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const ids = await myClients(db, P(req).userId);
    return (await db.query(`SELECT i.id, i.subject, i.status, i.priority, i.created_at, i.due_at, i.resolved_at, i.disposition, (i.status <> 'resolved' AND i.due_at < now()) sla_breached, w.name queue_name
      FROM queue_items i JOIN work_queues w ON w.id = i.queue_id WHERE i.client_id = ANY($1::uuid[]) ORDER BY i.created_at DESC LIMIT 300`, [ids])).rows;
  }));
}));

