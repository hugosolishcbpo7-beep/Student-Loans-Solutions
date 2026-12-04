import { describe, it, expect, beforeAll } from 'vitest';
import { getCtx, makeUser } from './helpers.js';
import { withTenant } from '../server/src/db/pool.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
let admin: any; let agentA: any; let agentB: any; let empA: any; let empB: any;
const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();

beforeAll(async () => {
  ctx = await getCtx();
  admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  const a = await makeUser(ctx.holdingsId, 'staff'); agentA = a.agent;
  const b = await makeUser(ctx.holdingsId, 'staff'); agentB = b.agent;
  const ua = (await agentA.get('/api/auth/me')).body.user.id, ub = (await agentB.get('/api/auth/me')).body.user.id;
  empA = (await admin.post('/api/workforce/employees').send({ full_name: 'Ana Agent', user_id: ua, employment_type: 'agent', title: 'BPO Agent' })).body;
  empB = (await admin.post('/api/workforce/employees').send({ full_name: 'Ben Agent', user_id: ub, employment_type: 'agent' })).body;
});

describe('Workforce scheduling & attendance', () => {
  it('schedules shifts and prevents overlapping shifts for the same employee (database exclusion constraint)', async () => {
    const s1 = await admin.post('/api/workforce/shifts').send({ employee_id: empA.id, starts_at: iso(-2 * 60_000), ends_at: iso(4 * 3.6e6), position: 'Queue' });
    expect(s1.status).toBe(201);
    const s2 = await admin.post('/api/workforce/shifts').send({ employee_id: empA.id, starts_at: iso(3.6e6), ends_at: iso(5 * 3.6e6) });
    expect(s2.status).toBe(409); expect(s2.body.error.code).toBe('shift_overlap');
    expect((await admin.post('/api/workforce/shifts').send({ employee_id: empA.id, starts_at: iso(30 * 3.6e6), ends_at: iso(29 * 3.6e6) })).status).toBe(400);
  });
  it('respects availability unless explicitly overridden', async () => {
    await admin.put(`/api/workforce/employees/${empB.id}/availability`).send({ slots: [{ weekday: 0, start_time: '09:00', end_time: '10:00' }] });
    const day = new Date(); day.setUTCDate(day.getUTCDate() + ((3 - day.getUTCDay() + 7) % 7 || 7)); day.setUTCHours(14, 0, 0, 0);   // a Wednesday 14:00 UTC
    const body = { employee_id: empB.id, starts_at: day.toISOString(), ends_at: new Date(day.getTime() + 3.6e6).toISOString() };
    expect((await admin.post('/api/workforce/shifts').send(body)).body.error.code).toBe('outside_availability');
    expect((await admin.post('/api/workforce/shifts').send({ ...body, allow_outside_availability: true })).status).toBe(201);
  });
  it('employee clocks in through the portal (linked to the active shift) — on-time attendance is computed', async () => {
    const r = await agentA.post('/api/portal/employee/clock-in').send({});
    expect(r.status).toBe(201); expect(r.body.shift_id).toBeTruthy();
    expect((await agentA.post('/api/portal/employee/clock-in').send({})).body.error.code).toBe('already_clocked_in');
    const me = await agentA.get('/api/portal/employee/me');
    expect(me.body.shifts.find((s: any) => s.id === r.body.shift_id).attendance).toBe('on_time');
  });
  it('late and absent are derived from real entries', async () => {
    const lateShift = (await admin.post('/api/workforce/shifts').send({ employee_id: empB.id, starts_at: iso(-3 * 3.6e6), ends_at: iso(-2 * 3.6e6), allow_outside_availability: true })).body;
    const absentShift = (await admin.post('/api/workforce/shifts').send({ employee_id: empB.id, starts_at: iso(-6 * 3.6e6), ends_at: iso(-5 * 3.6e6), allow_outside_availability: true })).body;
    await admin.post('/api/workforce/time-entries').send({ employee_id: empB.id, clock_in: iso(-3 * 3.6e6 + 20 * 60_000), clock_out: iso(-2 * 3.6e6), note: 'Badge reader offline; supervisor entry' });
    const list = await admin.get(`/api/workforce/shifts?employee_id=${empB.id}`);
    expect(list.body.find((s: any) => s.id === lateShift.id).attendance).toBe('late');
    expect(list.body.find((s: any) => s.id === absentShift.id).attendance).toBe('absent');
    const att = await admin.get(`/api/workforce/attendance?from=${iso(-24 * 3.6e6)}&to=${iso(24 * 3.6e6)}`);
    const b = att.body.find((x: any) => x.employee_id === empB.id);
    expect(b.late).toBe(1); expect(b.absent).toBe(1); expect(b.worked_hours).toBeCloseTo(0.67, 1);
  });
  it('staff cannot manage schedules', async () => {
    expect((await agentA.post('/api/workforce/shifts').send({ employee_id: empA.id, starts_at: iso(9e7), ends_at: iso(9.1e7) })).status).toBe(403);
  });
});

describe('BPO operations', () => {
  let client: any; let other: any; let queue: any;
  it('creates clients, campaigns and queues with SLA', async () => {
    client = (await admin.post('/api/bpo/clients').send({ name: 'Acme Health', default_sla_minutes: 30 })).body;
    other = (await admin.post('/api/bpo/clients').send({ name: 'Other Client', default_sla_minutes: 60 })).body;
    const camp = (await admin.post('/api/bpo/campaigns').send({ client_id: client.id, name: 'Inbound care', channel: 'voice' })).body;
    queue = (await admin.post('/api/bpo/queues').send({ client_id: client.id, campaign_id: camp.id, name: 'Tier 1' })).body;
    expect(queue.sla_minutes).toBe(30);
    for (const [s, p] of [['Billing question', 3], ['Urgent: claim denied', 1], ['Address change', 4]]) await admin.post(`/api/bpo/queues/${queue.id}/items`).send({ subject: s, priority: p });
    const oq = (await admin.post('/api/bpo/queues').send({ client_id: other.id, name: 'Other T1' })).body;
    await admin.post(`/api/bpo/queues/${oq.id}/items`).send({ subject: 'Other client secret item' });
    const qs = await admin.get('/api/bpo/queues');
    expect(qs.body.find((q: any) => q.id === queue.id).waiting).toBe(3);
  });
  it('pull-next requires clock-in and hands out the highest priority first; two agents never get the same item', async () => {
    expect((await agentB.post('/api/portal/employee/queue/next').send({ queue_id: queue.id })).body.error.code).toBe('not_clocked_in');
    await agentB.post('/api/portal/employee/clock-in').send({});
    const [a, b] = await Promise.all([agentA.post('/api/portal/employee/queue/next').send({ queue_id: queue.id }), agentB.post('/api/portal/employee/queue/next').send({ queue_id: queue.id })]);
    expect(a.body.id).not.toBe(b.body.id);
    expect([a.body.subject, b.body.subject]).toContain('Urgent: claim denied');
  });
  it('agents can only work their own items; resolution needs a disposition; state machine enforced', async () => {
    const mine = (await agentA.get('/api/portal/employee/me')).body.queue_items[0];
    const theirs = (await agentB.get('/api/portal/employee/me')).body.queue_items[0];
    expect((await agentA.post(`/api/portal/employee/queue/${theirs.id}/status`).send({ status: 'in_progress' })).status).toBe(403);
    expect((await agentA.post(`/api/portal/employee/queue/${mine.id}/status`).send({ status: 'resolved' })).status).toBe(400);
    expect((await agentA.post(`/api/portal/employee/queue/${mine.id}/status`).send({ status: 'in_progress' })).body.first_response_at).toBeTruthy();
    expect((await agentA.post(`/api/portal/employee/queue/${mine.id}/status`).send({ status: 'resolved', disposition: 'Resolved first contact' })).body.status).toBe('resolved');
    expect((await agentA.post(`/api/portal/employee/queue/${mine.id}/status`).send({ status: 'in_progress' })).status).toBe(422);
  });
  it('QA scorecards use a transparent weighted average; the agent can acknowledge', async () => {
    const q = await admin.post('/api/workforce/qa').send({ employee_id: empA.id, client_id: client.id, criteria: [{ name: 'Greeting', weight: 1, score: 100 }, { name: 'Resolution', weight: 3, score: 80 }], comments: 'Good call' });
    expect(Number(q.body.score)).toBe(85);
    expect((await agentA.post(`/api/portal/employee/qa/${q.body.id}/acknowledge`).send({})).body.acknowledged_at).toBeTruthy();
    expect((await agentB.post(`/api/portal/employee/qa/${q.body.id}/acknowledge`).send({})).status).toBe(404);
  });
  it('client report is computed from stored data', async () => {
    const r = await admin.get(`/api/bpo/clients/${client.id}/report`);
    expect(r.body.total).toBe(3); expect(r.body.resolved).toBe(1); expect(r.body.sla_compliance_pct).toBe(100); expect(r.body.qa.avg_score).toBe(85);
  });
  it('a BPO client user sees ONLY their own client and nothing else in the platform', async () => {
    const cu = await makeUser(ctx.holdingsId, 'bpo_client');
    const uid = (await cu.agent.get('/api/auth/me')).body.user.id;
    expect((await cu.agent.get('/api/bpo-client/report')).status).toBe(403);           // not linked yet
    expect((await admin.post(`/api/bpo/clients/${client.id}/users`).send({ user_id: uid })).status).toBe(201);
    const rep = await cu.agent.get('/api/bpo-client/report');
    expect(rep.body.map((x: any) => x.client.name)).toEqual(['Acme Health']);
    const items = await cu.agent.get('/api/bpo-client/items');
    expect(items.body.length).toBe(3);
    expect(JSON.stringify(items.body)).not.toContain('Other client secret item');
    for (const path of ['/api/bpo/clients', '/api/crm/leads', '/api/tenant/structure', '/api/mission/overview', '/api/events/recent', '/api/approvals', '/api/sunstudio/status'])
      expect((await cu.agent.get(path)).status).toBe(403);
  });
  it('tenant isolation holds for workforce and BPO tables', async () => {
    const rows = await withTenant(ctx.demoId, async (db) => (await db.query(`SELECT (SELECT count(*) FROM queue_items)::int q, (SELECT count(*) FROM employees)::int e, (SELECT count(*) FROM shifts)::int s`)).rows[0]);
    expect(rows).toEqual({ q: 0, e: 0, s: 0 });
  });
});
