export type EventStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED'
  | 'DLQ';

export interface WebhookEventRow {
  id: string;
  idempotency_key: string;
  event_type: string;
  payload: unknown;
  signature_valid: boolean;
  status: EventStatus;
  attempts: number;
  last_error: string | null;
  trace_id: string | null;
  created_at: string;
  updated_at: string;
  processed_at: string | null;
}

export interface WebhookJobData {
  eventId: string;
  traceId?: string;
}
