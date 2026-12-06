import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT } from '../config.js';

const MIGRATIONS = path.join(ROOT, 'server/migrations');

/** Applies pending SQL migrations as the schema owner, each in its own transaction, then grants runtime access. */
export async function migrate(log = console.log): Promise<string[]> {
  const client = new pg.Client({ connectionString: config.DATABASE_OWNER_URL });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      await client.query('BEGIN');
      try {
        await client.query(fs.readFileSync(path.join(MIGRATIONS, f), 'utf8'));
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        await client.query('COMMIT');
        applied.push(f);
        log(`applied ${f}`);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${f} failed: ${(e as Error).message}`);
      }
    }
    // Runtime role: DML only. No DDL, not owner, RLS enforced.
    await client.query(`
      GRANT USAGE ON SCHEMA public TO aetherion_app;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO aetherion_app;
      REVOKE INSERT, UPDATE, DELETE ON audit_log FROM aetherion_app;
      REVOKE ALL ON schema_migrations FROM aetherion_app;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO aetherion_app;
      GRANT EXECUTE ON FUNCTION audit_append(uuid,text,text,text,text,text,jsonb), audit_verify(), lead_assigned_agent(uuid), packet_agent_signature(uuid), lead_agent_autosign(uuid) TO aetherion_app;
    `);
  } finally {
    await client.end();
  }
  return applied;
}

if (process.argv[1] && process.argv[1].endsWith('migrate.ts')) {
  migrate()
    .then((a) => console.log(a.length ? `${a.length} migration(s) applied` : 'database up to date'))
    .catch((e) => { console.error(e.message); process.exit(1); });
}
