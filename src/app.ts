import express from 'express';
import pinoHttp from 'pino-http';
import { logger } from './logger';
import { traceMiddleware, TraceRequest } from './middleware/trace';
import { verifyWebhookSignature, RawBodyRequest } from './middleware/signature';
import webhooksRouter from './routes/webhooks';
import adminRouter from './routes/admin';

export function createApp() {
  const app = express();

  app.use(traceMiddleware);

  app.use(
    pinoHttp({
      logger,
      customProps: (req) => ({
        traceId: (req as TraceRequest).traceId,
      }),
      // Keep logs concise
      autoLogging: {
        ignore: (req) => req.url === '/health',
      },
    })
  );

  // JSON parser that preserves the raw body for HMAC verification.
  app.use(
    express.json({
      limit: '1mb',
      verify: (req: RawBodyRequest, _res, buf) => {
        req.rawBody = Buffer.from(buf);
      },
    })
  );

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'webhook-idempotency-service' });
  });

  // Signature validation applies to webhook ingestion.
  app.use('/webhooks', verifyWebhookSignature, webhooksRouter);
  app.use('/admin', adminRouter);

  // Error handler
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const traceId = (req as TraceRequest).traceId;
    logger.error({ msg: 'unhandled_error', traceId, error: err?.message || String(err), stack: err?.stack });
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
