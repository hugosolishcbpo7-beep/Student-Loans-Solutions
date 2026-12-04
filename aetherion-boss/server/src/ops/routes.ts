import { Router } from 'express';
import { z } from 'zod';
import path from 'node:path';
import { ah, forbidden, notFound } from '../lib/errors.js';
import { requirePerm } from '../auth/service.js';
import { createBackup, verifyBackup, listBackups } from './backup.js';
import { config } from '../config.js';

export const opsRouter = Router();
const platformOnly = (req: any, _res: any, next: any) => (req.principal?.platform ? next() : next(forbidden('Backups are platform-scoped')));
opsRouter.get('/ops/backups', requirePerm('backup.manage'), platformOnly, ah(async (_req, res) => res.json({ backups: await listBackups(), schedule: { interval_hours: config.BACKUP_INTERVAL_HOURS, retention: config.BACKUP_RETENTION, verify_after_backup: config.BACKUP_VERIFY, directory: config.BACKUP_DIR } })));
opsRouter.post('/ops/backups', requirePerm('backup.manage'), platformOnly, ah(async (req, res) => res.status(201).json(await createBackup('manual', req.principal!.userId))));
opsRouter.post('/ops/backups/:id/verify', requirePerm('backup.manage'), platformOnly, ah(async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const b = (await listBackups()).find((x: any) => x.id === id && x.status === 'succeeded');
  if (!b) throw notFound('Backup not found');
  if (!path.resolve(b.location).startsWith(path.resolve(config.BACKUP_DIR))) throw forbidden('Backup outside the configured directory');
  res.json(await verifyBackup(b.location, req.principal!.userId));
}));
