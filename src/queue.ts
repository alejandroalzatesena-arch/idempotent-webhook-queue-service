import { Queue, QueueEvents } from 'bullmq';
import IORedis from 'ioredis';
import { config } from './config';
import { logger } from './logger';
import { WebhookJobData } from './types';

export const redisConnection = new IORedis(config.redisUrl, {
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
});

redisConnection.on('error', (err) => {
  logger.error({ msg: 'redis_error', err: err.message });
});

export const webhookQueue = new Queue<WebhookJobData>(config.queueName, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: config.queueAttempts,
    backoff: {
      type: 'exponential',
      delay: config.queueBackoffDelayMs,
    },
    removeOnComplete: 1000,
    removeOnFail: 5000,
  },
});

export const webhookQueueEvents = new QueueEvents(config.queueName, {
  connection: redisConnection.duplicate(),
});

export async function closeQueue(): Promise<void> {
  await webhookQueue.close();
  await webhookQueueEvents.close();
  await redisConnection.quit();
}
