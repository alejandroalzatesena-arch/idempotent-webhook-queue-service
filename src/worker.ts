import { Worker, Job } from 'bullmq';
import { config } from './config';
import { initDb, closeDb } from './db';
import { logger, childLogger } from './logger';
import { redisConnection } from './queue';
import { getEventById, markEventCompleted, markEventFailed, markEventProcessing } from './services/eventService';
import { processWebhookEvent } from './services/processor';
import { WebhookJobData } from './types';

async function handleJob(job: Job<WebhookJobData>) {
  const baseLog = childLogger({
    worker: true,
    jobId: job.id,
    eventId: job.data.eventId,
    traceId: job.data.traceId,
  });

  const event = await markEventProcessing(job.data.eventId);
  if (!event) {
    baseLog.warn({ msg: 'job_event_not_found' });
    return;
  }

  const log = baseLog.child({ eventType: event.event_type, attempt: event.attempts });
  log.info({ msg: 'event_processing_started', status: event.status });

  try {
    // Reloading the row after increment gives us the attempt count used for demo logic.
    const current = (await getEventById(event.id)) || event;
    await processWebhookEvent(current);
    await markEventCompleted(event.id);
    log.info({ msg: 'event_processing_completed' });
  } catch (err: any) {
    const message = err?.message || String(err);
    const maxAttempts = job.opts.attempts ?? config.queueAttempts;
    const isFinalAttempt = job.attemptsMade + 1 >= maxAttempts;
    const finalStatus = isFinalAttempt ? 'DLQ' : 'FAILED';

    await markEventFailed(event.id, message, finalStatus);

    log.error({
      msg: isFinalAttempt ? 'event_processing_dlq' : 'event_processing_failed_will_retry',
      error: message,
      attemptsMade: job.attemptsMade + 1,
      maxAttempts,
      finalStatus,
    });

    // Rethrow so BullMQ applies retry/backoff/DLQ semantics.
    throw err;
  }
}

async function main() {
  await initDb();

  const worker = new Worker<WebhookJobData>(config.queueName, handleJob, {
    connection: redisConnection,
    concurrency: config.workerConcurrency,
  });

  worker.on('ready', () => {
    logger.info({ msg: 'worker_ready', queue: config.queueName, concurrency: config.workerConcurrency });
  });

  worker.on('error', (err) => {
    logger.error({ msg: 'worker_error', error: err.message });
  });

  worker.on('failed', (job, err) => {
    logger.warn({
      msg: 'worker_job_failed_event',
      jobId: job?.id,
      eventId: job?.data?.eventId,
      traceId: job?.data?.traceId,
      attemptsMade: job?.attemptsMade,
      error: err?.message,
    });
  });

  worker.on('completed', (job) => {
    logger.info({
      msg: 'worker_job_completed_event',
      jobId: job.id,
      eventId: job.data.eventId,
      traceId: job.data.traceId,
    });
  });

  const shutdown = async (signal: string) => {
    logger.info({ msg: 'worker_shutdown_start', signal });
    try {
      await worker.close();
      await redisConnection.quit();
      await closeDb();
      logger.info({ msg: 'worker_shutdown_complete' });
      process.exit(0);
    } catch (err: any) {
      logger.error({ msg: 'worker_shutdown_error', error: err?.message || String(err) });
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error({ msg: 'worker_startup_failed', error: err?.message || String(err), stack: err?.stack });
  process.exit(1);
});
