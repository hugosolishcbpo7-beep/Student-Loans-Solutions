import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { coreRouter, authed } from './modules/core.routes.js';
import { changeNotifier } from './events/sync.js';
import { businessRouter } from './modules/business.routes.js';
import { platformRouter } from './modules/platform.routes.js';
import { integrationRouter } from './modules/integration.routes.js';
import { agreementsRouter, signRouter } from './modules/agreements/routes.js';
import { workforceRouter, bpoClientRouter } from './modules/workforce.routes.js';
import { casesRouter } from './modules/cases.routes.js';
import { clientFileRouter } from './modules/clientfile.routes.js';
import { crmOpsRouter } from './modules/crmops.routes.js';
import { clientServiceRouter } from './modules/clientservice.routes.js';
import { loanProgramsRouter } from './modules/loanprograms.routes.js';
import { intakePublicRouter, intakeAdminRouter } from './modules/intake.routes.js';
import { portfolioRouter } from './modules/portfolio.routes.js';
import { invoicesRouter } from './modules/invoices.routes.js';
import { academyRouter, certificateRouter } from './modules/academy.routes.js';
import { portalRouter, portalPublicRouter } from './modules/portal.routes.js';
import { opsRouter } from './ops/routes.js';
import { errorHandler } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { ROOT } from './config.js';
import { initKeys } from './sentinel/crypto.js';

export function buildApp() {
  initKeys();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      // All code and assets are served locally — no external CDNs.
      directives: { 'default-src': ["'self'"], 'script-src': ["'self'"], 'style-src': ["'self'", "'unsafe-inline'"], 'img-src': ["'self'", 'data:', 'blob:'], 'connect-src': ["'self'"], 'font-src': ["'self'", 'data:'], 'frame-src': ["'self'", 'blob:'], 'object-src': ["'self'", 'blob:'], 'frame-ancestors': ["'self'"] },
    },
  }));
  app.use(express.json({ limit: '15mb' }));
  app.use(cookieParser());
  app.use((req, res, next) => {
    req.eventId = crypto.randomUUID();
    res.setHeader('X-Event-Id', req.eventId);
    const t = Date.now();
    const url = req.originalUrl.split('?')[0];
    res.on('finish', () => { if (url.startsWith('/api')) logger.info({ method: req.method, path: url, status: res.statusCode, ms: Date.now() - t, event_id: req.eventId }, 'http'); });
    next();
  });
  // CSRF defence for cookie sessions: state-changing API calls must come from our own origin.
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('origin');
    if (origin && new URL(origin).host !== req.get('host')) return res.status(403).json({ error: { code: 'csrf', message: 'Cross-origin request rejected' } });
    next();
  });

  app.use('/api/integration', integrationRouter);   // Sun Studio callbacks (capability tokens only)
  app.use('/api/sign', signRouter);                 // one-time signing links (token only)
  app.use('/api/public/intake', intakePublicRouter); // website inquiries (intake key only, rate-limited)
  app.use('/api/portal-activate', portalPublicRouter); // one-time customer portal activation
  app.use('/api/certificates', certificateRouter);   // public certificate verification
  app.use('/api', coreRouter);
  app.use('/api', authed);
  authed.use(changeNotifier);                        // whole-system sync: every committed change refreshes every open screen
  authed.use(platformRouter);
  authed.use(agreementsRouter);
  authed.use(workforceRouter);
  authed.use(casesRouter);
  authed.use(clientFileRouter);
  authed.use(crmOpsRouter);
  authed.use(clientServiceRouter);
  authed.use(loanProgramsRouter);
  authed.use(intakeAdminRouter);
  authed.use(portfolioRouter);
  authed.use(invoicesRouter);
  authed.use(academyRouter);
  authed.use(portalRouter);
  authed.use(bpoClientRouter);
  authed.use(opsRouter);
  authed.use(businessRouter);
  app.use('/api', (_req, res) => res.status(404).json({ error: { code: 'not_found', message: 'Unknown API route' } }));

  const dist = path.join(ROOT, 'client/dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  app.use(errorHandler);
  return app;
}
