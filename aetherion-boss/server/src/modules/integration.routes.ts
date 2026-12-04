/**
 * Inbound endpoint for the existing Sun Studio (Helios / AI Swarm agents).
 * Authenticated ONLY by a per-task capability token issued by Aetherion. No session cookies, no general API access.
 */
import { Router } from 'express';
import { z } from 'zod';
import { ah, unauthorized } from '../lib/errors.js';
import { rateLimit } from '../auth/ratelimit.js';
import { resolveCapability, executeToolForAgent, recordHeliosResult, type Capability } from './sunstudio/bridge.js';

export const integrationRouter = Router();
integrationRouter.use(rateLimit({ windowMs: 60_000, max: 300 }));
integrationRouter.use(ah(async (req, _res, next) => {
  const h = req.headers.authorization;
  const cap = h?.startsWith('Bearer ') ? await resolveCapability(h.slice(7)) : null;
  if (!cap) throw unauthorized('Invalid, expired or completed capability token');
  (req as any).capability = cap;
  next();
}));
const cap = (req: any) => req.capability as Capability;

integrationRouter.get('/context', (req, res) => { const c = cap(req); res.json({ task_id: c.taskId, tenant_id: c.tenantId, agent: c.agentKey, tools: c.tools }); });
integrationRouter.post('/tools/:tool', ah(async (req, res) => res.json(await executeToolForAgent(cap(req), req.params.tool, req.body?.input ?? {}))));
integrationRouter.post('/result', ah(async (req, res) => {
  const b = z.object({ status: z.enum(['succeeded', 'failed']), output: z.unknown().optional(), error: z.string().max(2000).optional(), model: z.string().max(120).optional(), helios_task_id: z.string().max(120).optional() }).parse(req.body);
  res.json(await recordHeliosResult(cap(req), b));
}));
