import { buildApp } from './app.js';
import { config } from './config.js';
import { logger } from './lib/logger.js';
import { migrate } from './db/migrate.js';
import { appPool, withPlatform } from './db/pool.js';
import { guardKeyring } from './sentinel/keyguard.js';
import { initKeys, lockKeyGeneration } from './sentinel/crypto.js';
import { startBackupScheduler } from './ops/backup.js';

await migrate((m) => logger.info(m));
try {
  const k = await withPlatform((db) => guardKeyring(db, config.AETHERION_KEY_DIR, initKeys, lockKeyGeneration));
  logger.info(k === 'record' ? 'encryption key ring fingerprint recorded' : 'encryption key ring verified');
} catch (e) {
  logger.error((e as Error).message);
  await appPool.end();
  process.exit(1);
}
const server = buildApp().listen(config.PORT, '127.0.0.1', () => logger.info(`Aetherion BOSS listening on http://127.0.0.1:${config.PORT}`));

startBackupScheduler();
const shutdown = () => { logger.info('shutting down'); server.close(() => appPool.end().then(() => process.exit(0))); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
