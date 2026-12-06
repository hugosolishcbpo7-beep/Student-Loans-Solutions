import request from 'supertest';
import pg from 'pg';
import { buildApp } from '../server/src/app.js';
import { seed } from '../server/src/db/seed.js';
import { withPlatform } from '../server/src/db/pool.js';
import { hashPassword } from '../server/src/auth/service.js';
import { decrypt } from '../server/src/sentinel/crypto.js';

export const OWNER = { email: 'phoenix@aetherion.test', password: 'Owner-Test-Password-123' };
export const PW = 'Tenant-Test-Password-123';

let ctx: Awaited<ReturnType<typeof setup>> | null = null;

async function setup() {
  const ids = await seed({ ownerEmail: OWNER.email, ownerPassword: OWNER.password, quiet: true });
  const app = buildApp();
  return { app, ...ids };
}
export async function getCtx() { return (ctx ??= await setup()); }

/** Logged-in supertest agent (cookie session). */
export async function loginAs(email: string, password: string) {
  const { app } = await getCtx();
  const agent = request.agent(app);
  const r = await agent.post('/api/auth/login').send({ email, password });
  if (r.status !== 200) throw new Error(`login failed ${r.status} ${JSON.stringify(r.body)}`);
  return agent;
}

/** Create a user directly (platform scope) with the given tenant role. */
export async function makeUser(tenantId: string, roleKey: string, opts: { email?: string; phone?: string; mfa?: boolean } = {}) {
  const email = opts.email ?? `${roleKey}-${Math.random().toString(36).slice(2, 8)}@t.test`;
  await withPlatform(async (db) => {
    const u = (await db.query(`INSERT INTO users (tenant_id, email, phone, display_name, password_hash, mfa_required) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [tenantId, email, opts.phone ?? '+15555550100', roleKey, await hashPassword(PW), opts.mfa ?? false])).rows[0];
    // 'super_admin': stands in for the Platform Owner working inside this tenant — the only one who may customize the system
    if (roleKey === 'super_admin') await db.query(`INSERT INTO roles (tenant_id, key, name, permissions, is_system) VALUES ($1, 'super_admin', 'Super admin (test stand-in for the Platform Owner)', ARRAY['*'], false) ON CONFLICT DO NOTHING`, [tenantId]);
    const r = (await db.query(`SELECT id FROM roles WHERE tenant_id = $1 AND key = $2`, [tenantId, roleKey])).rows[0];
    await db.query(`INSERT INTO user_roles (user_id, role_id, tenant_id) VALUES ($1,$2,$3)`, [u.id, r.id, tenantId]);
  });
  return { email, agent: await loginAs(email, PW) };
}

/** Owner-side read of the encrypted local outbox (what an operator does with `npm run outbox`). */
export async function lastOutboxBody(recipient: string) {
  return withPlatform(async (db) => {
    const r = (await db.query(`SELECT body_enc FROM outbox_messages WHERE recipient = $1 ORDER BY created_at DESC LIMIT 1`, [recipient])).rows[0];
    return decrypt(r.body_enc, `outbox:${recipient}`);
  });
}

/** Superuser-free owner connection for tests that must inspect raw storage. */
export const ownerClient = async () => { const c = new pg.Client({ connectionString: process.env.TEST_DATABASE_OWNER_URL }); await c.connect(); await c.query(`SET app.platform = 'on'`); return c; };

/** Publish a config document through the real API and return the published row. */
export async function publishConfig(agent: request.Agent, kind: string, key: string, document: unknown, ack = false) {
  const d = await agent.post('/api/designer/configs').send({ kind, key, scope_level: 'tenant', document });
  if (d.status !== 201) throw new Error(`draft failed: ${JSON.stringify(d.body)}`);
  const p = await agent.post(`/api/designer/configs/${d.body.id}/publish`).send({ acknowledge_warnings: ack });
  return { draft: d.body, publish: p };
}
