import type { Mail } from './templates.js';

export type SendResult =
  | { ok: true }
  // `busyForMs`: Resend takes nothing from this account for so long, whichever mail it is.
  | { ok: false; permanent: boolean; reason: string; busyForMs?: number };

export type Outgoing = Mail & { id: string };

export type Send = (mail: Outgoing) => Promise<SendResult>;

const TIMEOUT_MS = 5000;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

// As long as Resend asks, when it says so in seconds. A quota that is used up says nothing useful
// for a long while; anything else is soon over.
function busyFor(response: Response, name: string): number {
  const asked = response.headers.get('retry-after') ?? '';
  const quota = name === 'daily_quota_exceeded' || name === 'monthly_quota_exceeded';
  const wait = /^\d+$/.test(asked) ? Number(asked) * SECOND : quota ? HOUR : MINUTE;
  return Math.min(HOUR, Math.max(SECOND, wait));
}

// What may well succeed later: a key or a domain that is not set up yet, a quota, a busy or broken
// service, and a send of the same mail that Resend has not finished.
const worthRetrying = (status: number, name: string) =>
  [401, 403, 429].includes(status) ||
  status >= 500 ||
  (status === 409 && name === 'concurrent_idempotent_requests');

// Resend's own message quotes what it was sent, so only the name of the error is read, and only
// when it looks like one.
async function errorName(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { name?: unknown } | null;
  const name = body?.name;
  return typeof name === 'string' && /^[a-z_]{1,64}$/.test(name) ? name : '';
}

export function createResendSender({
  apiKey,
  from,
  fetch,
}: {
  apiKey: string;
  from: string;
  fetch: typeof globalThis.fetch;
}): Send {
  return async ({ id, toEmail, replyTo, subject, html, text }) => {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          // Resend sends a mail once for each key, so one sent again after a lost answer is safe.
          'Idempotency-Key': `outbox/${id}`,
        },
        body: JSON.stringify({
          from,
          to: [toEmail],
          reply_to: replyTo ?? undefined,
          subject,
          html,
          text,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) return { ok: true };
      const name = await errorName(response);
      return {
        ok: false,
        permanent: !worthRetrying(response.status, name),
        reason: name ? `${response.status} ${name}` : String(response.status),
        busyForMs: response.status === 429 ? busyFor(response, name) : undefined,
      };
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      return { ok: false, permanent: false, reason: timedOut ? 'timeout' : 'network error' };
    }
  };
}
