/** Self-service password reset — real PostgreSQL, real Argon2id, real encrypted outbox; no mocks. */
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { getCtx, makeUser, lastOutboxBody, ownerClient, PW } from './helpers.js';
import { withPlatform } from '../server/src/db/pool.js';
import { sha256 } from '../server/src/sentinel/crypto.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
const NEW_PW = 'Brand-New-Password-2026!';
const tokenFrom = (body: string) => { const m = body.match(/\/reset-password#([A-Za-z0-9_-]+)/); if (!m) throw new Error('no reset link in message'); return m[1]; };
const reset = (email: string) => request(ctx.app).post('/api/auth/password-reset/request').send({ email });
const complete = (token: string, new_password: string) => request(ctx.app).post('/api/auth/password-reset/complete').send({ token, new_password });
const login = (email: string, password: string) => request(ctx.app).post('/api/auth/login').send({ email, password });
const outboxCount = (recipient: string) => withPlatform(async (db) => Number((await db.query(`SELECT count(*) FROM outbox_messages WHERE recipient = $1 AND subject = 'Aetherion password reset'`, [recipient])).rows[0].count));

beforeAll(async () => { ctx = await getCtx(); });

describe('Password reset', () => {
  it('answers identically for known and unknown addresses; only a real active account receives a link', async () => {
    const { email } = await makeUser(ctx.holdingsId, 'staff');
    const known = await reset(email).expect(202);
    const unknown = await reset(`nobody-${Date.now()}@t.test`).expect(202);
    expect(known.body).toEqual(unknown.body);
    expect(await outboxCount(email)).toBe(1);
  });

  it('stores only the hash of the token; the link resets the password, revokes every session and is single use', async () => {
    const { email, agent } = await makeUser(ctx.holdingsId, 'staff');
    await agent.get('/api/auth/me').expect(200);
    await reset(email).expect(202);
    const token = tokenFrom(await lastOutboxBody(email));

    const c = await ownerClient();
    const rows = (await c.query(`SELECT pr.token_hash FROM password_resets pr JOIN users u ON u.id = pr.user_id WHERE u.email = $1`, [email])).rows;
    await c.end();
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(sha256(token));
    expect(rows[0].token_hash).not.toContain(token);

    await complete(token, NEW_PW).expect(200);
    await agent.get('/api/auth/me').expect(401);              // existing session revoked
    await login(email, PW).expect(401);                        // old password no longer works
    await login(email, NEW_PW).expect(200);                    // new password works (Argon2id)
    const again = await complete(token, 'Another-New-Password-1!').expect(400);
    expect(again.body.error.code).toBe('reset_invalid');       // single use

    const stored = await withPlatform(async (db) => (await db.query('SELECT password_hash FROM users WHERE email = $1', [email])).rows[0].password_hash);
    expect(stored.startsWith('$argon2id$')).toBe(true);
  });

  it('a newer request invalidates the earlier link; expired links and weak passwords are refused', async () => {
    const { email } = await makeUser(ctx.holdingsId, 'staff');
    await reset(email).expect(202); const first = tokenFrom(await lastOutboxBody(email));
    await reset(email).expect(202); const second = tokenFrom(await lastOutboxBody(email));
    expect(first).not.toBe(second);
    expect((await complete(first, NEW_PW).expect(400)).body.error.code).toBe('reset_invalid');

    expect((await complete(second, 'short').expect(400)).body.error.code).toBe('weak_password');
    const c = await ownerClient();
    await c.query(`UPDATE password_resets SET expires_at = now() - interval '1 minute' WHERE token_hash = $1`, [sha256(second)]);
    await c.end();
    expect((await complete(second, NEW_PW).expect(400)).body.error.code).toBe('reset_invalid');
    await login(email, PW).expect(200);                        // nothing changed
  });

  it('suspended accounts receive no link and cannot complete a reset', async () => {
    const { email } = await makeUser(ctx.holdingsId, 'staff');
    await reset(email).expect(202); const token = tokenFrom(await lastOutboxBody(email));
    await withPlatform((db) => db.query(`UPDATE users SET status = 'suspended' WHERE email = $1`, [email]));
    await reset(email).expect(202);
    expect(await outboxCount(email)).toBe(1);                  // no second message
    await complete(token, NEW_PW).expect(400);
  });

  it('an account marked reset-required cannot sign in until it completes a reset; MFA is still required afterwards', async () => {
    const { email } = await makeUser(ctx.holdingsId, 'staff', { mfa: true });
    await withPlatform((db) => db.query(`UPDATE users SET password_hash = 'reset-required' WHERE email = $1`, [email]));
    await login(email, PW).expect(401);
    await reset(email).expect(202);
    await complete(tokenFrom(await lastOutboxBody(email)), NEW_PW).expect(200);
    const l = await login(email, NEW_PW).expect(200);
    expect(l.body.mfa_required).toBe(true);
  });

  it('records audit and security evidence without the token or password', async () => {
    const { email } = await makeUser(ctx.holdingsId, 'staff');
    await reset(email).expect(202); const token = tokenFrom(await lastOutboxBody(email));
    await complete(token, NEW_PW).expect(200);
    const c = await ownerClient();
    const uid = (await c.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id;
    const actions = (await c.query(`SELECT action, detail::text FROM audit_log WHERE actor_id = $1 AND action LIKE 'auth.password_reset.%' ORDER BY seq`, [uid])).rows;
    const sec = (await c.query(`SELECT kind, detail::text FROM security_events WHERE kind = 'password.reset' AND detail->>'user_id' = $1`, [uid])).rows;
    await c.end();
    expect(actions.map((a) => a.action)).toEqual(['auth.password_reset.requested', 'auth.password_reset.completed']);
    expect(sec).toHaveLength(1);
    for (const t of [...actions, ...sec].map((r) => r.detail)) { expect(t).not.toContain(token); expect(t).not.toContain(NEW_PW); }
  });
});
