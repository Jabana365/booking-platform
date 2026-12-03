import type { Mail } from './templates.js';

export type SendResult = { ok: true } | { ok: false; permanent: boolean; reason: string };

export type Outgoing = Omit<Mail, 'replyTo'> & { id: string; replyTo: string | null };

export type Send = (mail: Outgoing) => Promise<SendResult>;

const TIMEOUT_MS = 5000;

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
      };
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      return { ok: false, permanent: false, reason: timedOut ? 'timeout' : 'network error' };
    }
  };
}
