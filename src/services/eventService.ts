import { pool } from '../db';
import { WebhookEventRow, EventStatus } from '../types';

export interface CreateEventInput {
  id: string;
  idempotencyKey: string;
  eventType: string;
  payload: unknown;
  traceId?: string;
}

export type CreateEventResult =
  | { kind: 'created'; event: WebhookEventRow }
  | { kind: 'duplicate'; event: WebhookEventRow };

export async function createEventIdempotent(
  input: CreateEventInput
): Promise<CreateEventResult> {
  const insert = await pool.query<WebhookEventRow>(
    `
    INSERT INTO webhook_events (
      id, idempotency_key, event_type, payload, signature_valid, status, attempts, trace_id
    ) VALUES ($1, $2, $3, $4::jsonb, TRUE, 'PENDING', 0, $5)
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING *
    `,
    [input.id, input.idempotencyKey, input.eventType, JSON.stringify(input.payload), input.traceId || null]
  );

  if (insert.rows.length > 0) {
    return { kind: 'created', event: insert.rows[0] };
  }

  const existing = await pool.query<WebhookEventRow>(
    `SELECT * FROM webhook_events WHERE idempotency_key = $1`,
    [input.idempotencyKey]
  );

  if (existing.rows.length === 0) {
    // Extremely unlikely race edge; surface as error to let caller retry.
    throw new Error('Idempotency conflict but existing row not found');
  }

  return { kind: 'duplicate', event: existing.rows[0] };
}

export async function getEventById(id: string): Promise<WebhookEventRow | null> {
  const res = await pool.query<WebhookEventRow>(`SELECT * FROM webhook_events WHERE id = $1`, [id]);
  return res.rows[0] || null;
}

export async function markEventProcessing(id: string): Promise<WebhookEventRow | null> {
  const res = await pool.query<WebhookEventRow>(
    `
    UPDATE webhook_events
    SET status = 'PROCESSING', attempts = attempts + 1, updated_at = NOW()
    WHERE id = $1
    RETURNING *
    `,
    [id]
  );
  return res.rows[0] || null;
}

export async function markEventCompleted(id: string): Promise<void> {
  await pool.query(
    `
    UPDATE webhook_events
    SET status = 'COMPLETED', last_error = NULL, updated_at = NOW(), processed_at = NOW()
    WHERE id = $1
    `,
    [id]
  );
}

export async function markEventFailed(
  id: string,
  errorMessage: string,
  finalStatus: EventStatus
): Promise<void> {
  await pool.query(
    `
    UPDATE webhook_events
    SET status = $2, last_error = $3, updated_at = NOW(),
        processed_at = CASE WHEN $2 IN ('FAILED','DLQ') THEN NOW() ELSE processed_at END
    WHERE id = $1
    `,
    [id, finalStatus, errorMessage.slice(0, 2000)]
  );
}

export interface ListEventsFilters {
  status?: string;
  eventType?: string;
  limit: number;
  offset: number;
}

export async function listEvents(filters: ListEventsFilters): Promise<{ items: WebhookEventRow[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  let idx = 1;

  if (filters.status) {
    conditions.push(`status = $${idx++}`);
    values.push(filters.status);
  }
  if (filters.eventType) {
    conditions.push(`event_type = $${idx++}`);
    values.push(filters.eventType);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRes = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text as count FROM webhook_events ${where}`,
    values
  );
  const total = parseInt(countRes.rows[0]?.count || '0', 10);

  const listValues = [...values, filters.limit, filters.offset];
  const listRes = await pool.query<WebhookEventRow>(
    `
    SELECT * FROM webhook_events
    ${where}
    ORDER BY created_at DESC
    LIMIT $${idx++} OFFSET $${idx++}
    `,
    listValues
  );

  return { items: listRes.rows, total };
}
