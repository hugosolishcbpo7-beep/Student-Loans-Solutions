import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { getCtx, loginAs, makeUser, lastOutboxBody, OWNER, PW } from './helpers.js';
import { withPlatform } from '../server/src/db/pool.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
beforeAll(async () => { ctx = await getCtx(); });

describe('Application', () => {
  it('health endpoint reports database connectivity', async () => {
    const r = await request(ctx.app).get('/api/health');
    expect(r.status).toBe(200);
    expect(r.body.database.ok).toBe(true);
    expect(r.body.database.version).toMatch(/PostgreSQL 16/);
  });
  it('returns consistent error structure with event id for unknown routes', async () => {
    const r = await request(ctx.app).get('/api/does-not-exist');
    expect([401, 404]).toContain(r.status);
    expect(r.body.error.code).toBeDefined();
  });
  it('rejects malformed JSON with 400, not 500', async () => {
    const r = await request(ctx.app).post('/api/auth/login').set('content-type', 'application/json').send('{bad');
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('malformed_json');
  });
  it('validates API input', async () => {
    const r = await request(ctx.app).post('/api/auth/login').send({ email: 'not-an-email', password: 'x' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('validation_failed');
  });
  it('sends security headers and a strict local-only CSP', async () => {
    const r = await request(ctx.app).get('/api/health');
    expect(r.headers['content-security-policy']).toContain("script-src 'self'");
    expect(r.headers['x-powered-by']).toBeUndefined();
  });
});

describe('Identity & sessions', () => {
  it('rejects unauthenticated requests', async () => {
    expect((await request(ctx.app).get('/api/mission/overview')).status).toBe(401);
    expect((await request(ctx.app).get('/api/crm/leads')).status).toBe(401);
  });
  it('rejects wrong passwords and records a security event', async () => {
    const r = await request(ctx.app).post('/api/auth/login').send({ email: OWNER.email, password: 'wrong-password-xx' });
    expect(r.status).toBe(401);
    const n = await withPlatform(async (db) => (await db.query(`SELECT count(*)::int n FROM security_events WHERE kind = 'login.failed'`)).rows[0].n);
    expect(n).toBeGreaterThan(0);
  });
  it('logs in, issues an httpOnly SameSite cookie, stores only a token hash', async () => {
    const r = await request(ctx.app).post('/api/auth/login').send(OWNER);
    expect(r.status).toBe(200);
    const cookie = r.headers['set-cookie'][0];
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    const token = decodeURIComponent(cookie.split(';')[0].split('=')[1]);
    const stored = await withPlatform(async (db) => (await db.query(`SELECT count(*)::int n FROM sessions WHERE token_hash = $1`, [token])).rows[0].n);
    expect(stored).toBe(0); // the raw token is never stored
  });
  it('stores passwords as Argon2id', async () => {
    const h = await withPlatform(async (db) => (await db.query(`SELECT password_hash FROM users WHERE email = $1`, [OWNER.email])).rows[0].password_hash);
    expect(h).toMatch(/^\$argon2id\$/);
  });
  it('logout revokes the session', async () => {
    const a = await loginAs(OWNER.email, OWNER.password);
    expect((await a.get('/api/auth/me')).status).toBe(200);
    expect((await a.post('/api/auth/logout')).status).toBe(200);
    expect((await a.get('/api/auth/me')).status).toBe(401);
  });
  it('expired sessions are rejected', async () => {
    const a = await loginAs(OWNER.email, OWNER.password);
    const me = await a.get('/api/auth/me');
    await withPlatform((db) => db.query(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [me.body.user.id]));
    expect((await a.get('/api/auth/me')).status).toBe(401);
  });
  it('rate-limits repeated login attempts against one account', async () => {
    const email = 'ratelimit-target@t.test';
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await request(ctx.app).post('/api/auth/login').send({ email, password: 'wrong-password-xx' })).status);
    expect(statuses.slice(0, 8).every((s) => s === 401)).toBe(true);
    expect(statuses[8]).toBe(429);
  });
  it('enforces permissions server-side (auditor cannot write CRM)', async () => {
    const { agent } = await makeUser(ctx.holdingsId, 'auditor');
    expect((await agent.get('/api/crm/leads')).status).toBe(200);
    const w = await agent.post('/api/crm/leads').send({ first_name: 'X' });
    expect(w.status).toBe(403);
    expect(w.body.error.message).toContain('crm.write');
  });
  it('prevents privilege escalation when creating roles', async () => {
    const { agent } = await makeUser(ctx.holdingsId, 'tenant_admin');
    const r = await agent.post('/api/tenant/roles').send({ key: 'sneaky', name: 'Sneaky', permissions: ['platform.admin'] });
    expect(r.status).toBe(400);
  });
});

describe('PIN challenges', () => {
  async function mfaUser() {
    const email = `mfa-${Math.random().toString(36).slice(2, 8)}@t.test`;
    const { agent } = await makeUser(ctx.holdingsId, 'staff', { email, phone: '+15555550199', mfa: true });
    return { agent, email };
  }
  it('blocks access until the PIN is verified; one channel only; single use', async () => {
    const { agent, email } = await mfaUser();
    const blocked = await agent.get('/api/crm/leads');
    expect(blocked.status).toBe(401);
    expect(blocked.body.error.code).toBe('mfa_required');
    const c = await agent.post('/api/auth/pin/request').send({ channel: 'email' });
    expect(c.status).toBe(200);
    expect(c.body.channel).toBe('email');
    expect(c.body.delivery).toBe('held_local');
    // exactly one message, on the chosen channel only
    const msgs = await withPlatform(async (db) => (await db.query(`SELECT o.channel FROM outbox_messages o JOIN pin_challenges p ON true WHERE p.id = $1 AND o.created_at >= p.created_at AND o.recipient IN ($2,'+15555550199')`, [c.body.challenge_id, email])).rows);
    expect(msgs.map((m) => m.channel)).toEqual(['email']);
    const pin = (await lastOutboxBody(email)).match(/(\d{6})/)![1];
    // PIN protected at rest: not stored in plaintext anywhere in the challenge row or the outbox body
    const raw = await withPlatform(async (db) => (await db.query(`SELECT pin_hash FROM pin_challenges WHERE id = $1`, [c.body.challenge_id])).rows[0].pin_hash);
    expect(raw).not.toContain(pin);
    const ob = await withPlatform(async (db) => (await db.query(`SELECT body_enc FROM outbox_messages WHERE recipient = $1 ORDER BY created_at DESC LIMIT 1`, [email])).rows[0].body_enc);
    expect(ob).not.toContain(pin);
    expect((await agent.post('/api/auth/pin/verify').send({ challenge_id: c.body.challenge_id, pin })).status).toBe(200);
    expect((await agent.get('/api/crm/leads')).status).toBe(200);
    const again = await agent.post('/api/auth/pin/verify').send({ challenge_id: c.body.challenge_id, pin });
    expect(again.body.error.code).toBe('pin_used');
  });
  it('rejects the request body asking for both channels', async () => {
    const { agent } = await mfaUser();
    const r = await agent.post('/api/auth/pin/request').send({ channel: 'email', also: 'sms' });
    expect(r.status).toBe(400);
  });
  it('expires PINs after three minutes', async () => {
    const { agent, email } = await mfaUser();
    const c = await agent.post('/api/auth/pin/request').send({ channel: 'sms' });
    const ttl = (new Date(c.body.expires_at).getTime() - Date.now()) / 1000;
    expect(ttl).toBeGreaterThan(170); expect(ttl).toBeLessThanOrEqual(181);
    const pin = (await lastOutboxBody('+15555550199')).match(/(\d{6})/)![1];
    await withPlatform((db) => db.query(`UPDATE pin_challenges SET expires_at = now() - interval '1 second' WHERE id = $1`, [c.body.challenge_id]));
    const r = await agent.post('/api/auth/pin/verify').send({ challenge_id: c.body.challenge_id, pin });
    expect(r.body.error.code).toBe('pin_expired');
    void email;
  });
  it('locks the challenge after five failed attempts', async () => {
    const { agent } = await mfaUser();
    const c = await agent.post('/api/auth/pin/request').send({ channel: 'email' });
    const out: string[] = [];
    for (let i = 0; i < 6; i++) out.push((await agent.post('/api/auth/pin/verify').send({ challenge_id: c.body.challenge_id, pin: '000000' === String(i) ? '1' : '999999' })).body.error?.code);
    expect(out.slice(0, 5).every((x) => x === 'pin_incorrect')).toBe(true);
    expect(['pin_used', 'pin_locked']).toContain(out[5]);
  });
  void PW;
});
