import { createHmac } from 'node:crypto';
import { sameText } from '../secrets.ts';

/** The signature TimestampedHmacSha256V1 of webhook-delivery-kit (docs/security.md there), for sending and receiving. */
const TOLERANCE_SECONDS = 300;

export const signature = (secret: string, timestamp: string, key: string, event: string, body: string): string =>
  createHmac('sha256', Buffer.from(secret, 'base64')).update(`v1\n${timestamp}\n${key}\n${event}\n${body}`).digest('hex');

export function signedHeaders(secret: string, key: string, event: string, body: string, now: Date, attempt = 1): Record<string, string> {
  const timestamp = String(Math.floor(now.getTime() / 1000));
  return {
    'Content-Type': 'application/json',
    'Idempotency-Key': key,
    'Webhook-Event': event,
    'Webhook-Attempt': String(attempt),
    'Webhook-Timestamp': timestamp,
    'Webhook-Signature': `v1=${signature(secret, timestamp, key, event, body)}`,
  };
}

/** Whether a received request is signed with the secret and is fresh. */
export function verifySignature(secret: string, headers: Record<string, unknown>, body: string, now: Date): boolean {
  const get = (name: string) => (typeof headers[name] === 'string' ? (headers[name] as string) : '');
  const timestamp = get('webhook-timestamp');
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(now.getTime() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const [key, event] = [get('idempotency-key'), get('webhook-event')];
  if (!key || /[\r\n]/.test(key + event)) return false;
  const expected = signature(secret, timestamp, key, event, body);
  return get('webhook-signature')
    .split(',')
    .slice(0, 10)
    .some((s) => sameText(s.trim(), `v1=${expected}`));
}
