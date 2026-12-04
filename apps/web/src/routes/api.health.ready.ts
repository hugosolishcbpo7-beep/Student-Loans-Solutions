import { json, withApi } from '@/lib/api.server';
import { verifyDatabaseReadiness } from '@/platform/db/postgres.server';

const readiness = withApi(async () => {
  try {
    await verifyDatabaseReadiness();
    return json({ ok: true, ready: true, database: 'postgresql' });
  } catch {
    return json({ ok: false, ready: false, database: 'unavailable' }, { status: 503 });
  }
});

export const loader = readiness;
export const action = readiness;
