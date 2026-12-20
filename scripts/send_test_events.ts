import crypto from 'crypto';

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'super_secret_webhook_key';

interface TestEvent {
  name: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  signature: 'valid' | 'invalid';
}

function signBody(body: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function sendEvent(test: TestEvent) {
  const body = JSON.stringify(test.payload);
  const goodSignature = signBody(body, WEBHOOK_SECRET);
  const signature = test.signature === 'valid' ? goodSignature : 'deadbeef';

  const res = await fetch(`${BASE_URL}/webhooks/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Signature': signature,
      'Idempotency-Key': test.idempotencyKey,
      'X-Trace-Id': `test-${test.name}-${Date.now()}`,
    },
    body,
  });

  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }

  console.log(`\n=== ${test.name} ===`);
  console.log(`HTTP ${res.status}`);
  console.log(JSON.stringify(parsed, null, 2));
  return { status: res.status, body: parsed };
}

async function listEvents() {
  const res = await fetch(`${BASE_URL}/admin/events?limit=20&offset=0`);
  const data = await res.json();
  console.log('\n=== Admin events (latest 20) ===');
  console.log(JSON.stringify(data, null, 2));
}

async function main() {
  const now = Date.now();

  const validEvent: TestEvent = {
    name: '1) valid_event',
    idempotencyKey: `idem-valid-${now}`,
    signature: 'valid',
    payload: {
      eventId: `evt-valid-${now}`,
      type: 'order.created',
      data: { orderId: 'ORD-1001', amount: 49.99, currency: 'USD' },
    },
  };

  const duplicateEvent: TestEvent = {
    name: '2) duplicate_event_same_idempotency_key',
    idempotencyKey: validEvent.idempotencyKey, // same key on purpose
    signature: 'valid',
    payload: {
      eventId: `evt-valid-${now}`,
      type: 'order.created',
      data: { orderId: 'ORD-1001', amount: 49.99, currency: 'USD' },
    },
  };

  const invalidSignatureEvent: TestEvent = {
    name: '3) invalid_signature',
    idempotencyKey: `idem-badsig-${now}`,
    signature: 'invalid',
    payload: {
      eventId: `evt-badsig-${now}`,
      type: 'order.created',
      data: { orderId: 'ORD-1002', amount: 10.0 },
    },
  };

  const retryEvent: TestEvent = {
    name: '4) retry_then_success (simulate=fail_once)',
    idempotencyKey: `idem-retry-${now}`,
    signature: 'valid',
    payload: {
      eventId: `evt-retry-${now}`,
      type: 'payment.capture',
      data: { paymentId: 'PAY-77' },
      simulate: 'fail_once',
    },
  };

  console.log(`Sending test events to ${BASE_URL}`);
  console.log('Make sure the API and worker are running and WEBHOOK_SECRET matches.');

  await sendEvent(validEvent);
  await sendEvent(duplicateEvent);
  await sendEvent(invalidSignatureEvent);
  await sendEvent(retryEvent);

  console.log('\nWaiting 3s for worker to process retry event...');
  await sleep(3000);
  await listEvents();

  console.log('\nDone. Tip: send an event with simulate="always_fail" to see DLQ after retries.');
}

main().catch((err) => {
  console.error('Test script failed:', err);
  process.exit(1);
});
