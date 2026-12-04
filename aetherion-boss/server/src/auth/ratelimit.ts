import type { NextFunction, Request, Response } from 'express';

/** Fixed-window in-process rate limiter (single-node deployment). */
export function rateLimit(opts: { windowMs: number; max: number; key?: (req: Request) => string }) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const k = (opts.key?.(req) ?? req.ip ?? 'unknown') + '|' + req.path;
    const now = Date.now();
    let h = hits.get(k);
    if (!h || h.reset < now) { h = { n: 0, reset: now + opts.windowMs }; hits.set(k, h); }
    h.n++;
    res.setHeader('RateLimit-Remaining', Math.max(0, opts.max - h.n));
    if (h.n > opts.max) {
      res.setHeader('Retry-After', Math.ceil((h.reset - now) / 1000));
      return res.status(429).json({ error: { code: 'rate_limited', message: 'Too many requests' } });
    }
    if (hits.size > 10_000) for (const [key, v] of hits) if (v.reset < now) hits.delete(key);
    next();
  };
}
