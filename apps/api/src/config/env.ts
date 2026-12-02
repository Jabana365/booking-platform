import { isIP } from 'node:net';
import { z } from 'zod';

export class EnvError extends Error {}

// Trusting "everything" would let any client forge its IP and dodge rate limits.
function isProxyAddress(entry: string): boolean {
  const [address = '', prefix, ...rest] = entry.split('/');
  const family = isIP(address);
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  const bits = Number(prefix);
  return /^\d+$/.test(prefix) && bits >= 1 && bits <= (family === 4 ? 32 : 128);
}

function serviceUrl(...protocols: string[]) {
  return z.string().refine(
    (value) => {
      const url = URL.parse(value);
      return url !== null && url.hostname !== '' && protocols.includes(url.protocol);
    },
    { message: `must be a ${protocols.join(' or ')} URL with a host` },
  );
}

function proxyList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  TRUST_PROXY: z
    .string()
    .default('')
    .transform(proxyList)
    .refine((entries) => entries.every(isProxyAddress), {
      message: 'must be a comma-separated list of IP addresses or CIDRs (never "true" or /0)',
    }),
  DATABASE_URL: serviceUrl('postgres:', 'postgresql:'),
  // Postgres runs with max_connections=50; leave room for migrations and backups.
  DB_POOL_MAX: z.coerce.number().int().min(1).max(40).default(15),
  REDIS_URL: serviceUrl('redis:', 'rediss:'),
});

export type Env = z.infer<typeof schema>;

export function loadEnv(source: Record<string, string | undefined>): Env {
  const set = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''));
  const result = schema.safeParse(set);
  const problems = (result.error?.issues ?? []).map(
    (issue) => `${issue.path.join('.')}: ${issue.message}`,
  );
  // Checked outside the schema so it is reported even when other variables are also wrong.
  if (set.NODE_ENV === 'production' && proxyList(set.TRUST_PROXY ?? '').length === 0) {
    problems.push('TRUST_PROXY: required in production');
  }
  if (!result.success || problems.length > 0) {
    throw new EnvError(`Invalid environment:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}
