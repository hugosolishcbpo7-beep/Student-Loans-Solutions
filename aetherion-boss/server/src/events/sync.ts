/**
 * Whole-system sync: after every successful change made through the staff API (create, update, delete), a
 * `data.changed` event goes out on the tenant's live stream, so every open screen of every user in that tenant —
 * every tab of the client file, the Agreement Center, System Designer — refreshes at the same time.
 * Sent on the response's `finish`, i.e. after the transaction committed; failed requests send nothing. The event carries
 * no record data (only the area, the client id when the URL names one, and who made the change); screens re-read what
 * they show through the normal permission-checked API.
 */
import type { Request, Response, NextFunction } from 'express';
import { bus } from './bus.js';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SKIP = /^\/(auth|events)\//;

export function changeNotifier(req: Request, res: Response, next: NextFunction) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) || SKIP.test(req.path)) return next();
  res.on('finish', () => {
    if (res.statusCode >= 400 || !req.principal) return;
    const path = req.path;
    bus.publish({ tenantId: req.principal.tenantId ?? null, type: 'data.changed', payload: {
      area: path.split('/')[1] ?? 'other',
      lead_id: /\/crm\/(?:clients|leads)\/([0-9a-f-]{36})/i.exec(path)?.[1] ?? null,
      route: `${req.method} ${path.replace(UUID, ':id')}`,
      by: req.principal.userId,
    } });
  });
  next();
}
