/**
 * Advisor login, the CRM workspace and agreement signing moved to Aetherion BOSS (first-party; PocketBase removed).
 * /login, /crm and /sign/:token forward to the matching Aetherion address configured in AETHERION_PUBLIC_URL.
 */
import { redirect, useLoaderData, type LoaderFunctionArgs } from 'react-router';

export const loader = ({ request, params }: LoaderFunctionArgs) => {
	const base = (process.env.AETHERION_PUBLIC_URL ?? '').replace(/\/+$/, '');
	const path = new URL(request.url).pathname;
	const target = path.startsWith('/sign/') && params.token ? `/sign/${encodeURIComponent(params.token)}` : path === '/crm' ? '/crm' : '/';
	if (/^https?:\/\//.test(base)) throw redirect(`${base}${target}`, 302);
	return { configured: false };
};

export const meta = () => [{ title: 'Advisor workspace — Student Loans Solutions' }, { name: 'robots', content: 'noindex' }];

export default function AetherionMoved() {
	useLoaderData<typeof loader>();
	return (
		<main className="page-section" style={{ maxWidth: 640, margin: '64px auto', padding: '0 16px' }}>
			<h1>The advisor workspace has moved</h1>
			<p>Advisor sign-in, client files and agreement signing now run in Aetherion BOSS. Ask your administrator for the Aetherion address.</p>
			<p><a href="/">Return to the home page</a></p>
		</main>
	);
}
