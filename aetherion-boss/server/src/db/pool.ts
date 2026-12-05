import pg from 'pg';
import { config } from '../config.js';

// Return bigint/numeric aggregates as strings → parse where needed.
pg.types.setTypeParser(20, (v) => Number(v)); // int8 → number (amounts are minor units, safe below 2^53)

/** Runtime pool: non-owner role, Row-Level Security always applies.
 *  connectionTimeoutMillis: during a network partition requests fail fast (503/500) instead of hanging. */
export const appPool = new pg.Pool({ connectionString: config.DATABASE_APP_URL, max: 15, connectionTimeoutMillis: 5_000 });
// An idle pooled connection that PostgreSQL drops (restart, failover, network loss) emits 'error' on the pool.
// Without a listener Node treats it as unhandled and the whole server exits. The broken client is discarded by
// the pool; new requests reconnect once PostgreSQL is reachable again. Only the message is logged (no URL).
appPool.on('error', (e) => { console.error(`[aetherion-db] idle connection lost: ${e.message}`); });

export type Db = pg.PoolClient;

async function scoped<T>(settings: Record<string, string>, fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await appPool.connect();
  try {
    await client.query('BEGIN');
    for (const [k, v] of Object.entries(settings)) {
      await client.query('SELECT set_config($1, $2, true)', [k, v]);
    }
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Run inside a transaction scoped to exactly one tenant. RLS hides every other tenant. */
export const withTenant = <T>(tenantId: string, fn: (db: Db) => Promise<T>) =>
  scoped({ 'app.tenant_id': tenantId, 'app.platform': 'off' }, fn);

/** Platform-scoped transaction (login lookup, platform administration). Use deliberately. */
export const withPlatform = <T>(fn: (db: Db) => Promise<T>) => scoped({ 'app.tenant_id': '', 'app.platform': 'on' }, fn);

/** Scope chosen from the authenticated principal. */
export const withScope = <T>(scope: { tenantId: string | null; platform: boolean }, fn: (db: Db) => Promise<T>) =>
  scope.platform && !scope.tenantId ? withPlatform(fn) : withTenant(scope.tenantId!, fn);

export async function pingDb(): Promise<{ ok: boolean; latency_ms: number; version?: string; error?: string }> {
  const t = Date.now();
  try {
    const r = await appPool.query('SELECT version()');
    return { ok: true, latency_ms: Date.now() - t, version: String(r.rows[0].version).split(' on ')[0] };
  } catch (e) {
    return { ok: false, latency_ms: Date.now() - t, error: (e as Error).message };
  }
}
