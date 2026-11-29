import type { Route } from './+types/api.request-password-reset';
import { withApi, apiError, readJsonBody } from '@/lib/api.server';
import { pocketbaseAdmin } from '@/lib/pocketbase-client.server';
import { clientIdentifier, createRateLimiter } from '@/lib/rate-limit.server';
import logger from '@/lib/logger.server';

const GENERIC_RESPONSE = {
	message: 'If an account exists for that email address, password-reset instructions will be sent.',
};

// Password-reset requests are more expensive than ordinary API reads. This
// endpoint-specific limit is applied in addition to the shared withApi limit.
const allowPasswordReset = createRateLimiter({
	maxRequests: 5,
	windowSeconds: 15 * 60,
});

const isValidEmail = (value: string): boolean =>
	value.length <= 254 &&
	/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

/**
 * Requests a reset through PocketBase's built-in endpoint. PocketBase and the
 * existing onMailerRecordPasswordResetSend hook remain responsible for
 * generating the token and delivering the branded email.
 *
 * Every syntactically valid address receives the same public response. In
 * particular, there is no superuser account lookup and provider failures are
 * recorded without including request data or provider error details.
 */
export const action = withApi(async ({ request }) => {
	if (request.method !== 'POST') {
		return apiError(405, 'Method not allowed.');
	}

	let body: { email?: unknown };
	try {
		body = await readJsonBody<{ email?: unknown }>(request);
	} catch {
		return apiError(400, 'Invalid request.');
	}

	const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
	if (!isValidEmail(email)) {
		return apiError(422, 'Please enter a valid email address.');
	}

	const allowed = await allowPasswordReset(clientIdentifier(request)).catch(() => false);
	if (!allowed) {
		return apiError(429, 'Too many reset requests. Please try again later.');
	}

	try {
		await pocketbaseAdmin.send('/api/collections/users/request-password-reset', {
			method: 'POST',
			body: { email },
		});
	} catch {
		// Do not log the email, PocketBase response, exception, or reset token.
		// The public response deliberately remains indistinguishable.
		logger.error('Password-reset provider request failed.');
	}

	return Response.json(GENERIC_RESPONSE, {
		headers: { 'Cache-Control': 'no-store' },
	});
});
