import type { Db } from './pool.js';
import { SYSTEM_ROLES } from '../auth/permissions.js';
import { ensureChart } from '../modules/finance/service.js';

/** Creates a tenant's system roles, its first administrator and its chart of accounts. Platform scope. */
export async function bootstrapTenant(db: Db, tenantId: string, email: string, displayName: string, passwordHash: string, phone?: string) {
  for (const r of SYSTEM_ROLES.filter((x) => x.key !== 'platform_owner')) {
    await db.query(`INSERT INTO roles (tenant_id, key, name, permissions, is_system) VALUES ($1,$2,$3,$4,true) ON CONFLICT DO NOTHING`, [tenantId, r.key, r.name, r.permissions]);
  }
  const u = (await db.query(`INSERT INTO users (tenant_id, email, phone, display_name, password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [tenantId, email, phone ?? null, displayName, passwordHash])).rows[0];
  const role = (await db.query(`SELECT id FROM roles WHERE tenant_id = $1 AND key = 'tenant_admin'`, [tenantId])).rows[0];
  await db.query(`INSERT INTO user_roles (user_id, role_id, tenant_id) VALUES ($1,$2,$3)`, [u.id, role.id, tenantId]);
  await ensureChart(db, tenantId);
  return u.id as string;
}

export async function ensurePlatform(db: Db) {
  await db.query(`INSERT INTO roles (tenant_id, key, name, permissions, is_system) VALUES (NULL,'platform_owner','Platform Owner (Phoenix)','{*}',true) ON CONFLICT DO NOTHING`);
  // AI Swarm agents are NOT created here: they are discovered from the existing Sun Studio (POST /api/sunstudio/agents/sync).
}
