/** `npm run agreements:install` — installs the current Student Loans Solutions Service Agreement in every tenant that has
 *  the Student Loans Solutions workspace, and retires older versions. Safe to run repeatedly. */
import { withPlatform, withTenant } from './pool.js';
import { installSlfTemplate } from '../modules/agreements/service.js';
import { purgeStoredFile } from '../modules/documents/store.js';

const rows = await withPlatform(async (db) => (await db.query(`SELECT tenant_id, id FROM businesses WHERE slug = 'student-loans-solutions'`)).rows);
for (const b of rows) {
  const r = await withTenant(b.tenant_id, (db) => installSlfTemplate(db, b.tenant_id, b.id, null));
  r.removed_files.forEach(purgeStoredFile);   // after commit
  const list = (v: number[]) => (v.length ? v.map((x) => `v${x}`).join(', ') : 'none');
  console.log(`tenant ${b.tenant_id}: ${r.installed ? 'installed' : 'already current'} v${r.template.version}; deleted ${list(r.deleted_versions)}; kept retired (used by sent agreements) ${list(r.retired_versions)}`);
}
process.exit(0);
