import { buildApp } from './app.js';
import { config } from './config.js';
import { logger } from './lib/logger.js';
import { migrate } from './db/migrate.js';
import { appPool } from './db/pool.js';
import { startBackupScheduler } from './ops/backup.js';

await migrate((m) => logger.info(m));
const server = buildApp().listen(config.PORT, '127.0.0.1', () => logger.info(`Aetherion BOSS listening on http://127.0.0.1:${config.PORT}`));

startBackupScheduler();
const shutdown = () => { logger.info('shutting down'); server.close(() => appPool.end().then(() => process.exit(0))); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
