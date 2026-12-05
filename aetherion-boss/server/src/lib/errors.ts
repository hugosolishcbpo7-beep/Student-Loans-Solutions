import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import crypto from 'node:crypto';
import { logger } from './logger.js';

export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}
export const badRequest = (msg: string, details?: unknown) => new AppError(400, 'bad_request', msg, details);
export const unauthorized = (msg = 'Authentication required') => new AppError(401, 'unauthorized', msg);
export const forbidden = (msg = 'Permission denied') => new AppError(403, 'forbidden', msg);
export const notFound = (msg = 'Not found') => new AppError(404, 'not_found', msg);
export const conflict = (msg: string) => new AppError(409, 'conflict', msg);

/** Wrap async route handlers so rejections reach the error middleware. */
export const ah =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res, next).catch(next);

/** Consistent error structure: { error: { code, message, details?, event_id } } */
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  const event_id = (req as any).eventId ?? crypto.randomUUID();
  if (err instanceof ZodError) {
    return res.status(400).json({ error: { code: 'validation_failed', message: 'Input validation failed', details: err.issues, event_id } });
  }
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details, event_id } });
  }
  // body-parser errors carry the raw request body (may contain credentials) — never log it.
  const bp = err as { type?: string; status?: number };
  if (bp?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'malformed_json', message: 'Request body is not valid JSON', event_id } });
  if (bp?.type === 'entity.too.large') return res.status(413).json({ error: { code: 'payload_too_large', message: 'Request body too large', event_id } });
  const pgErr = err as { code?: string; message?: string };
  if (pgErr?.code === '23505') return res.status(409).json({ error: { code: 'conflict', message: 'Duplicate value', event_id } });
  if (pgErr?.code === '23514') return res.status(409).json({ error: { code: 'constraint_violation', message: 'The change conflicts with a data-integrity rule; reload and try again', event_id } });
  if (pgErr?.code === '42501') return res.status(403).json({ error: { code: 'forbidden', message: 'Row-level security denied the operation', event_id } });
  if (pgErr?.code === 'P0001') return res.status(422).json({ error: { code: 'rule_violation', message: pgErr.message, event_id } });
  const e = err as Error;
  logger.error({ err: { name: e?.name, message: e?.message, stack: e?.stack }, event_id }, 'unhandled error');
  return res.status(500).json({ error: { code: 'internal', message: 'Internal server error', event_id } });
}
