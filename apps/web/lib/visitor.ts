import { isIP } from 'node:net';

// The address the proxy in front of us saw. Only the last entry of X-Forwarded-For is its own;
// anything before that is whatever the caller wrote.
export function visitorAddress(header: string | null): string | undefined {
  const last = header?.split(',').at(-1)?.trim();
  return last && isIP(last) ? last : undefined;
}
