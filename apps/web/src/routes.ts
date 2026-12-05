import { type RouteConfig, index, route } from '@react-router/dev/routes';

export default [
	index('routes/home.tsx'),
 route('login', 'routes/aetherion.tsx', { id: 'aetherion-login' }),
 route('crm', 'routes/aetherion.tsx', { id: 'aetherion-crm' }),
 route('privacy', 'routes/privacy.tsx'),
	route('sign/:token', 'routes/aetherion.tsx', { id: 'aetherion-sign' }),
	route('sitemap.xml', 'routes/sitemap.xml.ts'),
	route('robots.txt', 'routes/robots.txt.ts'),
	route('api/health', 'routes/api.health.ts'),
	route('api/health/ready', 'routes/api.health.ready.ts'),
	route('api/inquiries', 'routes/api.inquiries.ts'),
	route('api/*', 'routes/api.$.ts'),
] satisfies RouteConfig;
