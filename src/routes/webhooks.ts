import { Router } from 'express';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';
import { createEventIdempotent } from '../services/eventService';
import { webhookQueue } from '../queue';
import { logger } from '../logger';
import { TraceRequest } from '../middleware/trace';

const router = Router();

const webhookSchema = z.object({
  eventId: z.string().min(1).optional(),
  type: z.string().min(1),
  data: z.record(z.any()).default({}),
  // Optional field to drive demo behavior in the worker: "fail_once" | "always_fail"
  simulate: z.enum(['fail_once', 'always_fail']).optional(),
});

router.post('/events', async (req: TraceRequest, res) => {
  const traceId = req.traceId;
  const idempotencyKey = req.header('idempotency-key');

  if (!idempotencyKey || !idempotencyKey.trim()) {
    return res.status(400).json({ error: 'Missing Idempotency-Key header' });
  }

  const parsed = webhookSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Invalid payload',
      details: parsed.error.flatten(),
    });
  }

  const body = parsed.data;
  const eventId = body.eventId || uuidv4();
  const payload = {
    ...body,
    // normalize: ensure eventId is present in stored payload
    eventId,
  };

  try {
    const result = await createEventIdempotent({
      id: eventId,
      idempotencyKey: idempotencyKey.trim(),
      eventType: body.type,
      payload,
      traceId,
    });

    if (result.kind === 'duplicate') {
      logger.info({
        msg: 'webhook_duplicate_ignored',
        eventId: result.event.id,
        idempotencyKey: result.event.idempotency_key,
        status: result.event.status,
        traceId,
      });
      return res.status(200).json({
        ok: true,
        duplicate: true,
        message: 'Event already received (idempotent replay)',
        event: {
          id: result.event.id,
          status: result.event.status,
          idempotencyKey: result.event.idempotency_key,
        },
      });
    }

    await webhookQueue.add(
      'process-webhook',
      { eventId: result.event.id, traceId },
      {
        jobId: result.event.id, // aligns queue job with event id
      }
    );

    logger.info({
      msg: 'webhook_accepted',
      eventId: result.event.id,
      idempotencyKey: result.event.idempotency_key,
      type: result.event.event_type,
      traceId,
    });

    return res.status(202).json({
      ok: true,
      duplicate: false,
      message: 'Event accepted for processing',
      event: {
        id: result.event.id,
        status: result.event.status,
        idempotencyKey: result.event.idempotency_key,
      },
    });
  } catch (err: any) {
    logger.error({
      msg: 'webhook_ingest_error',
      traceId,
      error: err?.message || String(err),
    });
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
