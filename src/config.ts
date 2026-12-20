import dotenv from 'dotenv';

dotenv.config();

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  logLevel: process.env.LOG_LEVEL || 'info',
  webhookSecret: required('WEBHOOK_SECRET', 'change_me'),
  databaseUrl: required(
    'DATABASE_URL',
    'postgres://postgres:postgres@localhost:5432/webhooks'
  ),
  redisUrl: required('REDIS_URL', 'redis://localhost:6379'),
  queueName: process.env.QUEUE_NAME || 'webhook-events',
  queueAttempts: parseInt(process.env.QUEUE_ATTEMPTS || '5', 10),
  queueBackoffDelayMs: parseInt(process.env.QUEUE_BACKOFF_DELAY_MS || '1000', 10),
  workerConcurrency: parseInt(process.env.WORKER_CONCURRENCY || '5', 10),
};
