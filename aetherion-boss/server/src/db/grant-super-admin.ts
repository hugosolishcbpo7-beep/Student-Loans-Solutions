/** `npm run owner:super-admin -- <email>` — server-side only (the platform owner, on the server): gives that account the
 *  owner's full rights inside its company — including customizing the whole system (System Designer, client tabs,
 *  agreement templates). Owner decision 2026-12-06: "only me as super admin from the Hugo Solis and the Phoenix account".
 *  Nobody can do this from the app: a tenant role cannot hold or grant '*', and nobody can create a user more powerful
 *  than themselves. Recorded in the audit log. Safe to run again. */
import { withPlatform } from './pool.js';
import { audit } from '../sentinel/audit.js';

const email = (process.argv[2] ?? '').trim().toLowerCase();
if (!email.includes('@')) { console.error('Usage: npm run owner:super-admin -- <email>'); process.exit(1); }
const out = await withPlatform(async (db) => {
  const u = (await db.query(`SELECT id, tenant_id, display_name, status FROM users WHERE lower(email) = $1`, [email])).rows[0];
  if (!u) throw new Error(`No user with the email ${email}`);
  if (!u.tenant_id) return `${u.display_name} is the platform owner already (full rights)`;
  if (u.status !== 'active') throw new Error(`${u.display_name} is not active`);
  let role = (await db.query(`SELECT id FROM roles WHERE tenant_id = $1 AND key = 'owner_super_admin'`, [u.tenant_id])).rows[0];
  if (!role) role = (await db.query(`INSERT INTO roles (tenant_id, key, name, permissions, is_system) VALUES ($1, 'owner_super_admin', 'Super admin (owner)', ARRAY['*'], false) RETURNING id`, [u.tenant_id])).rows[0];
  const had = (await db.query(`SELECT 1 FROM user_roles WHERE user_id = $1 AND role_id = $2`, [u.id, role.id])).rowCount;
  if (!had) await db.query(`INSERT INTO user_roles (user_id, role_id, tenant_id) VALUES ($1, $2, $3)`, [u.id, role.id, u.tenant_id]);
  await audit(db, { tenantId: u.tenant_id, actorType: 'system', actorId: 'owner-cli', action: 'access.super_admin.granted', targetType: 'user', targetId: u.id, detail: { email, already: !!had } });
  return `${u.display_name} <${email}> is a super admin${had ? ' (already was)' : ''}. They see the change at their next sign-in.`;
});
console.log(out);
process.exit(0);
