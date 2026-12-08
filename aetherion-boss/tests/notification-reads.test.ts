/** Notification bell: opened / "mark all as read" alerts are stored per user (own rows only). Real PostgreSQL, TEST users. */
import { describe, it, expect, beforeAll } from 'vitest';
import { getCtx, makeUser } from './helpers.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let a: Agent; let b: Agent;
beforeAll(async () => {
  const ctx = await getCtx();
  a = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  b = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
});

describe('notification bell read state', () => {
  it('marks one alert, then all, as read — only for the user who read them', async () => {
    expect((await a.get('/api/auth/notification-reads').expect(200)).body).toEqual([]);
    await a.post('/api/auth/notification-reads').send({ keys: ['approval:1'] }).expect(200);
    await a.post('/api/auth/notification-reads').send({ keys: ['approval:1', 'sla:3', 'sec:2'] }).expect(200);   // mark all (repeats are fine)
    expect((await a.get('/api/auth/notification-reads').expect(200)).body.sort()).toEqual(['approval:1', 'sec:2', 'sla:3']);
    expect((await b.get('/api/auth/notification-reads').expect(200)).body).toEqual([]);
    await a.post('/api/auth/notification-reads').send({ keys: [] }).expect(400);
    await a.post('/api/auth/notification-reads').send({ keys: ['x'.repeat(301)] }).expect(400);
  });
});
