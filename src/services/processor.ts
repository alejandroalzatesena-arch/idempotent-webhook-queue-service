import { WebhookEventRow } from '../types';

/**
 * Simulated business processing for a webhook event.
 * 
 * Demo behavior:
 * - If payload.simulate === "fail_once" and attempts <= 1, throw to trigger a retry.
 * - If payload.simulate === "always_fail", throw to exhaust retries and go to DLQ.
 * - Otherwise, succeed.
 */
export async function processWebhookEvent(event: WebhookEventRow): Promise<void> {
  const payload = (event.payload || {}) as Record<string, unknown>;
  const simulate = payload['simulate'];

  // Simulate some work
  await new Promise((resolve) => setTimeout(resolve, 150));

  if (simulate === 'fail_once' && event.attempts <= 1) {
    throw new Error('Simulated transient failure (fail_once)');
  }

  if (simulate === 'always_fail') {
    throw new Error('Simulated permanent failure (always_fail)');
  }

  // Real processing would go here (e.g., update domain state, call downstream services).
  return;
}
