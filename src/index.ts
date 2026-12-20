import { createApp } from './app';
import { config } from './config';
import { initDb, closeDb } from './db';
import { logger } from './logger';
import { closeQueue } from './queue';

async function main() {
  await initDb();
  const app = createApp();

  const server = app.listen(config.port, () => {
    logger.info({ msg: 'api_listening', port: config.port, env: config.nodeEnv });
  });

  const shutdown = async (signal: string) => {
    logger.info({ msg: 'shutdown_start', signal });
    server.close(async () => {
      try {
        await closeQueue();
        await closeDb();
        logger.info({ msg: 'shutdown_complete' });
        process.exit(0);
      } catch (err: any) {
        logger.error({ msg: 'shutdown_error', error: err?.message || String(err) });
        process.exit(1);
      }
    });
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error({ msg: 'startup_failed', error: err?.message || String(err), stack: err?.stack });
  process.exit(1);
});
