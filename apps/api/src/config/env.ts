import { BlockList, isIP } from 'node:net';
import { emailSchema, passwordSchema } from '@booking/shared';
import { z } from 'zod';

export class EnvError extends Error {}

const unspecified = new BlockList();
unspecified.addAddress('0.0.0.0');
unspecified.addAddress('::', 'ipv6');
// An IPv4-mapped IPv6 range reaches into IPv4, so the IPv6 minimum prefix would not limit it.
const ipv4Mapped = new BlockList();
ipv4Mapped.addSubnet('::ffff:0:0', 96, 'ipv6');

// Trusting broad ranges would let any client forge its IP and dodge rate limits.
function isProxyAddress(entry: string): boolean {
  const [address = '', prefix, ...rest] = entry.split('/');
  const family = isIP(address);
  if (family === 0 || rest.length > 0) return false;
  if (unspecified.check(address, family === 4 ? 'ipv4' : 'ipv6')) return false;
  if (family === 6 && ipv4Mapped.check(address, 'ipv6')) return false;
  if (prefix === undefined) return true;
  const bits = Number(prefix);
  const [shortest, longest] = family === 4 ? [8, 32] : [32, 128];
  return /^\d+$/.test(prefix) && bits >= shortest && bits <= longest;
}

// Compared literally with the Origin header, hence no trailing slash. Plain http would put session
// cookies on the network, so only the local machine may use it.
function isOrigin(value: string): boolean {
  const url = URL.parse(value);
  if (url === null || url.origin !== value) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
}

const originRule = 'https://host[:port] without a path or trailing slash (http only for localhost or 127.0.0.1)';

function serviceUrl(...protocols: string[]) {
  return z.string().refine(
    (value) => {
      const url = URL.parse(value);
      return url !== null && url.hostname !== '' && protocols.includes(url.protocol);
    },
    { message: `must be a ${protocols.join(' or ')} URL with a host` },
  );
}

const databaseUrl = serviceUrl('postgres:', 'postgresql:');

// An address the API and browsers call, so a path would be dropped or misread by the S3 client.
// Also where the Stripe stand-in is reached.
const storageEndpoint = z.string().refine(
  (value) => {
    const url = URL.parse(value);
    return url !== null && ['http:', 'https:'].includes(url.protocol) && url.origin === value;
  },
  { message: 'must be http(s)://host[:port] without a path or trailing slash' },
);

// Keys are appended after a slash, so a trailing one would make a double slash.
const mediaBaseUrl = z.string().refine(
  (value) => {
    const url = URL.parse(value);
    return url !== null && ['http:', 'https:'].includes(url.protocol) && !value.endsWith('/');
  },
  { message: 'must be an http(s) address without a trailing slash' },
);

// Photos have their own key: the backup key can delete backups, and the API faces the internet.
const photoSettings = [
  'PHOTOS_ENDPOINT',
  'PHOTOS_REGION',
  'PHOTOS_BUCKET',
  'PHOTOS_KEY',
  'PHOTOS_SECRET',
  'MEDIA_BASE_URL',
] as const;

function commaList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const secret = z.string().min(32);

const accessTokenTtl = z
  .string()
  .regex(/^\d+[sm]$/, 'must be seconds or minutes, such as 90s or 15m')
  .transform((value) => Number(value.slice(0, -1)) * (value.endsWith('m') ? 60 : 1))
  .refine((seconds) => seconds >= 60 && seconds <= 3600, 'must be between 60s and 60m')
  .default(900);

const perMinute = (fallback: number) =>
  z.coerce.number().int().min(1).max(1_000_000).default(fallback);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  TRUST_PROXY: z
    .string()
    .default('')
    .transform(commaList)
    .refine((entries) => entries.every(isProxyAddress), {
      message:
        'must be a comma-separated list of IP addresses or CIDRs (never "true", an unspecified or IPv4-mapped address, or a prefix shorter than IPv4 /8 or IPv6 /32)',
    }),
  DATABASE_URL: databaseUrl,
  // Postgres runs with max_connections=50; leave room for migrations and backups.
  DB_POOL_MAX: z.coerce.number().int().min(1).max(40).default(15),
  REDIS_URL: serviceUrl('redis:', 'rediss:'),
  APP_ORIGIN: z.string().refine(isOrigin, { message: `must be ${originRule}` }),
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform(commaList)
    .refine((entries) => entries.every(isOrigin), {
      message: `must be a comma-separated list, each ${originRule}`,
    }),
  JWT_ACCESS_SECRET: secret,
  COOKIE_SECRET: secret,
  ACCESS_TOKEN_TTL: accessTokenTtl,
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  REFRESH_REUSE_GRACE_SECONDS: z.coerce.number().int().min(0).max(60).default(10),
  RATE_LIMIT_IP_PER_MIN: perMinute(300),
  RATE_LIMIT_TENANT_PER_MIN: perMinute(600),
  RATE_LIMIT_AUTH_PER_MIN: perMinute(10),
  RATE_LIMIT_BOOKING_PER_MIN: perMinute(10),
  // 0 turns the cache off.
  CATALOG_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).max(3600).default(300),
  // Both or neither; without them mail waits in the outbox.
  RESEND_API_KEY: z.string().min(1).optional(),
  EMAIL_FROM: z.string().min(1).optional(),
  // All or none, apart from the upload address; without them photos are off.
  PHOTOS_ENDPOINT: storageEndpoint.optional(),
  PHOTOS_UPLOAD_ENDPOINT: storageEndpoint.optional(),
  PHOTOS_REGION: z.string().min(1).optional(),
  PHOTOS_BUCKET: z.string().min(1).optional(),
  PHOTOS_KEY: z.string().min(1).optional(),
  PHOTOS_SECRET: z.string().min(1).optional(),
  MEDIA_BASE_URL: mediaBaseUrl.optional(),
  UPLOAD_MAX_BYTES: z.coerce.number().int().min(1).max(20_971_520).default(5_242_880),
  // Both or neither; without them every business takes requests, as before payments. Test mode only:
  // the platform is a showcase and never takes real money.
  STRIPE_SECRET_KEY: z
    .string()
    .refine((key) => !/^(sk|rk)_live_/.test(key), { message: 'must be a test-mode key' })
    .optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
  // Only for the stand-in that tests, CI and the simulated server use instead of Stripe.
  STRIPE_API_URL: storageEndpoint.optional(),
  // The platform's share of each payment, in hundredths of a percent.
  PLATFORM_FEE_BPS: z.coerce.number().int().min(0).max(10_000).default(0),
});

export interface StripeEnv {
  secretKey: string;
  webhookSecret: string;
  apiUrl?: string;
  feeBps: number;
}

export interface StorageEnv {
  endpoint: string;
  uploadEndpoint: string;
  region: string;
  bucket: string;
  key: string;
  secret: string;
  mediaBaseUrl: string;
}

const withStorage = schema.transform((env) => {
  const { PHOTOS_ENDPOINT, PHOTOS_REGION, PHOTOS_BUCKET, PHOTOS_KEY, PHOTOS_SECRET } = env;
  const storage: StorageEnv | null =
    PHOTOS_ENDPOINT && PHOTOS_REGION && PHOTOS_BUCKET && PHOTOS_KEY && PHOTOS_SECRET && env.MEDIA_BASE_URL
      ? {
          endpoint: PHOTOS_ENDPOINT,
          uploadEndpoint: env.PHOTOS_UPLOAD_ENDPOINT ?? PHOTOS_ENDPOINT,
          region: PHOTOS_REGION,
          bucket: PHOTOS_BUCKET,
          key: PHOTOS_KEY,
          secret: PHOTOS_SECRET,
          mediaBaseUrl: env.MEDIA_BASE_URL,
        }
      : null;
  const { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_API_URL } = env;
  const stripe: StripeEnv | null =
    STRIPE_SECRET_KEY && STRIPE_WEBHOOK_SECRET
      ? {
          secretKey: STRIPE_SECRET_KEY,
          webhookSecret: STRIPE_WEBHOOK_SECRET,
          ...(STRIPE_API_URL && { apiUrl: STRIPE_API_URL }),
          feeBps: env.PLATFORM_FEE_BPS,
        }
      : null;
  return { ...env, storage, stripe };
});

// Everything the API reads, so that a test can hold the Compose file to it.
export const envNames = Object.keys(schema.shape);

const seedSchema = z.object({
  DATABASE_URL: databaseUrl,
  SUPERADMIN_EMAIL: emailSchema,
  SUPERADMIN_BOOTSTRAP_PASSWORD: passwordSchema,
});

export type Env = z.infer<typeof withStorage>;

type Source = Record<string, string | undefined>;

function withoutEmpty(source: Source): Source {
  return Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''));
}

// Messages name variables only: values may be secrets and these end up in logs.
function parse<T>(shape: z.ZodType<T>, set: Source, otherProblems: string[] = []): T {
  const result = shape.safeParse(set);
  const problems = (result.error?.issues ?? [])
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .concat(otherProblems);
  if (!result.success || problems.length > 0) {
    throw new EnvError(`Invalid environment:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}

export function loadEnv(source: Source): Env {
  const set = withoutEmpty(source);
  // Rules across variables are checked outside the schema so they are reported even when other
  // variables are also wrong.
  const problems: string[] = [];
  if (set.NODE_ENV === 'production' && commaList(set.TRUST_PROXY ?? '').length === 0) {
    problems.push('TRUST_PROXY: required in production');
  }
  if (set.JWT_ACCESS_SECRET && set.JWT_ACCESS_SECRET === set.COOKIE_SECRET) {
    problems.push('COOKIE_SECRET: must differ from JWT_ACCESS_SECRET');
  }
  if ((set.RESEND_API_KEY === undefined) !== (set.EMAIL_FROM === undefined)) {
    problems.push('RESEND_API_KEY and EMAIL_FROM: set both or neither');
  }
  const photos = photoSettings.filter((name) => set[name] !== undefined).length;
  if (photos > 0 && photos < photoSettings.length) {
    problems.push('PHOTOS_* and MEDIA_BASE_URL: set all or none');
  }
  if ((set.STRIPE_SECRET_KEY === undefined) !== (set.STRIPE_WEBHOOK_SECRET === undefined)) {
    problems.push('STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET: set both or neither');
  }
  return parse(withStorage, set, problems);
}

export function loadSeedEnv(source: Source): z.infer<typeof seedSchema> {
  return parse(seedSchema, withoutEmpty(source));
}
