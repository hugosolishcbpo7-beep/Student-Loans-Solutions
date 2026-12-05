/**
 * Website readiness. The website keeps no database of its own: inquiries, sign-in, the CRM and signing all live in
 * Aetherion BOSS (PostgreSQL). The website is ready when the Aetherion server it forwards to answers its health check.
 */
import { json, withApi } from '@/lib/api.server';

const readiness = withApi(async () => {
	const base = (process.env.AETHERION_URL ?? '').replace(/\/+$/, '');
	if (!/^https?:\/\//.test(base)) return json({ ok: false, ready: false, aetherion: 'not_configured' }, { status: 503 });
	try {
		const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5_000) });
		if (!r.ok) return json({ ok: false, ready: false, aetherion: 'unavailable' }, { status: 503 });
		return json({ ok: true, ready: true, aetherion: 'available' });
	} catch {
		return json({ ok: false, ready: false, aetherion: 'unavailable' }, { status: 503 });
	}
});

export const loader = readiness;
export const action = readiness;
