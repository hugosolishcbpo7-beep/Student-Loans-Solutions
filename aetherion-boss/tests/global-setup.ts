/** Resets the dedicated test database (aetherion_test) to an empty schema before the run. Never touches the dev DB. */
import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { config as loadEnv } from 'dotenv';

export default async function () {
  const root = path.resolve(import.meta.dirname, '..');
  loadEnv({ path: path.join(root, '.env'), quiet: true });
  const url = process.env.TEST_DATABASE_OWNER_URL!;
  if (!url.endsWith('/aetherion_test')) throw new Error('Refusing to reset a non-test database');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await c.end();
  fs.rmSync(path.join(root, 'var/test-keys'), { recursive: true, force: true });
  fs.rmSync(path.join(root, 'var/test-storage'), { recursive: true, force: true });
}
