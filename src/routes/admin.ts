import { Router } from 'express';
import { z } from 'zod';
import { getEventById, listEvents } from '../services/eventService';

const router = Router();

const listQuerySchema = z.object({
  status: z.enum(['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'DLQ']).optional(),
  eventType: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

router.get('/events', async (req, res) => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid query params', details: parsed.error.flatten() });
  }

  const { status, eventType, limit, offset } = parsed.data;
  const result = await listEvents({ status, eventType, limit, offset });

  return res.json({
    ok: true,
    total: result.total,
    limit,
    offset,
    items: result.items,
  });
});

router.get('/events/:id', async (req, res) => {
  const event = await getEventById(req.params.id);
  if (!event) {
    return res.status(404).json({ error: 'Event not found' });
  }
  return res.json({ ok: true, event });
});

export default router;
