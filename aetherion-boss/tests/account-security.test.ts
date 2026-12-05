/** Sentinel self-service account security: recovery codes, password change, MFA enablement, verified phone enrollment. */
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { getCtx, makeUser, PW, lastOutboxBody, ownerClient } from './helpers.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
const login = async (email: string, password: string) => { const a = request.agent(ctx.app); const r = await a.post('/api/auth/login').send({ email, password }); return { a, r }; };
beforeAll(async () => { ctx = await getCtx(); });

describe('Account security', () => {
  it('recovery codes: re-auth required, shown once, stored hashed, single use, complete the MFA step', async () => {
    const u = await makeUser(ctx.holdingsId, 'staff', { mfa: false });
    await u.agent.post('/api/auth/recovery-codes').send({ password: 'wrong-password-xx' }).expect(401);
    const codes: string[] = (await u.agent.post('/api/auth/recovery-codes').send({ password: PW }).expect(200)).body.codes;
    expect(codes).toHaveLength(10); expect(new Set(codes).size).toBe(10);
    const o = await ownerClient();
    try { const stored = (await o.query(`SELECT code_hash FROM mfa_recovery_codes c JOIN users u ON u.id = c.user_id WHERE u.email = $1`, [u.email])).rows;
      expect(stored.some((s) => codes.some((c) => s.code_hash.includes(c.replace('-', ''))))).toBe(false); } finally { await o.end(); }
    await u.agent.post('/api/auth/mfa/enable').send({ password: PW }).expect(200);
    const { a, r } = await login(u.email, PW); expect(r.body.mfa_required).toBe(true);
    await a.get('/api/crm/leads').expect(401);                                                // blocked until MFA
    await a.post('/api/auth/mfa/recovery').send({ code: 'AAAAA-BBBBB' }).expect(401);
    const ok = await a.post('/api/auth/mfa/recovery').send({ code: codes[0].toLowerCase() }).expect(200);
    expect(ok.body.remaining).toBe(9);
    await a.get('/api/crm/leads').expect(200);
    const second = await login(u.email, PW);
    await second.a.post('/api/auth/mfa/recovery').send({ code: codes[0] }).expect(401);          // single use
    expect((await second.a.get('/api/auth/security').expect(401)).status).toBe(401);
    const third = await login(u.email, PW); await third.a.post('/api/auth/mfa/recovery').send({ code: codes[1] }).expect(200);
    expect((await third.a.get('/api/auth/security').expect(200)).body).toMatchObject({ mfa_required: true, recovery_codes_remaining: 8 });
  });

  it('issuing new codes revokes the old ones', async () => {
    const u = await makeUser(ctx.holdingsId, 'staff');
    const first: string[] = (await u.agent.post('/api/auth/recovery-codes').send({ password: PW }).expect(200)).body.codes;
    await u.agent.post('/api/auth/recovery-codes').send({ password: PW }).expect(200);
    await u.agent.post('/api/auth/mfa/enable').send({ password: PW }).expect(200);
    const { a } = await login(u.email, PW);
    await a.post('/api/auth/mfa/recovery').send({ code: first[0] }).expect(401);
  });

  it('password change: requires the current password, enforces strength, revokes other sessions, new password works', async () => {
    const u = await makeUser(ctx.holdingsId, 'staff');
    const other = await login(u.email, PW); await other.a.get('/api/auth/me').expect(200);
    await u.agent.post('/api/auth/password').send({ current_password: 'nope-nope-nope', new_password: 'Brand-New-Password-1' }).expect(401);
    await u.agent.post('/api/auth/password').send({ current_password: PW, new_password: 'short' }).expect(400);
    const r = await u.agent.post('/api/auth/password').send({ current_password: PW, new_password: 'Brand-New-Password-1' }).expect(200);
    expect(r.body.other_sessions_revoked).toBeGreaterThanOrEqual(1);
    await other.a.get('/api/auth/me').expect(401);                                             // the other device is signed out
    await u.agent.get('/api/auth/me').expect(200);                                             // this device stays signed in
    expect((await login(u.email, PW)).r.status).toBe(401);
    expect((await login(u.email, 'Brand-New-Password-1')).r.status).toBe(200);
  });

  it('phone enrollment: number is saved only after the PIN sent to it is verified; wrong PINs count down', async () => {
    const u = await makeUser(ctx.holdingsId, 'staff', { phone: '+15550100000' });
    await u.agent.post('/api/auth/phone').send({ phone: 'abc' }).expect(400);
    const c = (await u.agent.post('/api/auth/phone').send({ phone: '+1 555 020 3030' }).expect(200)).body;
    expect(c.delivery).toBe('held_local');
    expect((await u.agent.get('/api/auth/security').expect(200)).body.phone).toBe('••••••••0000');   // unchanged until verified
    const bad = await u.agent.post('/api/auth/phone/verify').send({ challenge_id: c.challenge_id, pin: '000000' }).expect(401);
    expect(bad.body.error.message).toContain('4 attempts left');
    const pin = (await lastOutboxBody('+15550203030')).match(/\d{6}/)![0];
    await u.agent.post('/api/auth/phone/verify').send({ challenge_id: c.challenge_id, pin }).expect(200);
    expect((await u.agent.get('/api/auth/security').expect(200)).body).toMatchObject({ phone: '••••••••3030', phone_verified: true });
    await u.agent.post('/api/auth/phone/verify').send({ challenge_id: c.challenge_id, pin }).expect(400);   // single use
  });

  it('there is no self-service way to switch MFA off', async () => {
    const u = await makeUser(ctx.holdingsId, 'staff');
    await u.agent.post('/api/auth/mfa/disable').send({ password: PW }).expect(404);
  });
});
