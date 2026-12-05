import { randomUUID } from 'node:crypto';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { expect, onTestFinished, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadEnv, type Env } from '../src/config/env.js';
import type { $Enums, Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import { hashPassword } from '../src/modules/auth/password.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createRedis } from '../src/plugins/redis.js';
import type { Payments } from '../src/plugins/stripe.js';
import { createTenant, createUser } from './factories.js';
import { testDatabaseUrl, testRedisUrl } from './test-env.js';

export function testEnv(overrides: Record<string, string> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: testDatabaseUrl,
    REDIS_URL: testRedisUrl,
    APP_ORIGIN: 'http://localhost',
    JWT_ACCESS_SECRET: 'j'.repeat(32),
    COOKIE_SECRET: 'c'.repeat(32),
    // Every test shares one Redis and, unless it says otherwise, one address.
    RATE_LIMIT_IP_PER_MIN: '1000000',
    RATE_LIMIT_TENANT_PER_MIN: '1000000',
    RATE_LIMIT_AUTH_PER_MIN: '1000000',
    RATE_LIMIT_BOOKING_PER_MIN: '1000000',
    ...overrides,
  });
}

// Closes itself when the calling test ends, so it must be called from inside a test.
export async function startApp(
  overrides: Record<string, string> = {},
  payments?: Payments,
): Promise<FastifyInstance> {
  const env = testEnv(overrides);
  const prisma = createPrisma(env.DATABASE_URL, env.DB_POOL_MAX);
  const redis = createRedis(env.REDIS_URL);
  const app = await buildApp({ env, prisma, redis, ...(payments && { payments }) });
  onTestFinished(async () => {
    await app.close();
    await prisma.$disconnect();
    redis.disconnect();
  });
  return app;
}

// Behaves like a browser on the app's own origin: keeps cookies and sends what writes require.
export function client(app: FastifyInstance, origin = testEnv().APP_ORIGIN, address?: string) {
  const cookies = new Map<string, string>();

  async function request(options: InjectOptions) {
    const response = await app.inject({
      ...options,
      cookies: Object.fromEntries(cookies),
      ...(address !== undefined && { remoteAddress: address }),
    });
    for (const { name, value } of response.cookies) {
      if (value === '') cookies.delete(name);
      else cookies.set(name, value);
    }
    return response;
  }

  const get = (url: string) => request({ method: 'GET', url });

  // A string body is sent as it is, so tests can send malformed JSON.
  async function send(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body?: object | string,
    headers?: Record<string, string>,
  ) {
    const { csrfToken } = (await get('/api/auth/csrf')).json<{ csrfToken: string }>();
    return request({
      method,
      url,
      headers: {
        origin,
        'x-csrf-token': csrfToken,
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...headers,
      },
      payload: typeof body === 'object' ? JSON.stringify(body) : body,
    });
  }

  return { get, send, cookies };
}

// For services called without the app.
export const noCache = { forget: async () => {} };

export const testPassword = randomUUID();

// The factory's default hash cannot be verified, so accounts that log in are made here.
export async function createLogin(
  prisma: PrismaClient,
  user: Omit<Parameters<typeof createUser>[1], 'passwordHash'>,
) {
  return createUser(prisma, { ...user, passwordHash: await hashPassword(testPassword) });
}

export async function signIn(app: FastifyInstance, email: string, origin?: string) {
  const browser = client(app, origin);
  const response = await browser.send('POST', '/api/auth/login', {
    email,
    password: testPassword,
  });
  return { browser, response };
}

export async function sessionOf(app: FastifyInstance, email: string) {
  const { browser, response } = await signIn(app, email);
  expect(response.statusCode).toBe(200);
  return {
    browser,
    access: browser.cookies.get('access') ?? '',
    refresh: browser.cookies.get('refresh') ?? '',
  };
}

export async function signedIn(
  app: FastifyInstance,
  prisma: PrismaClient,
  role: $Enums.Role,
  tenantId: string | null,
) {
  const user = await createLogin(prisma, { tenantId, role });
  return { user, ...(await sessionOf(app, user.email)) };
}

// A tenant with one signed-in owner and one signed-in staff member.
export async function business(app: FastifyInstance, prisma: PrismaClient) {
  const tenant = await createTenant(prisma);
  const owner = await signedIn(app, prisma, 'TENANT_OWNER', tenant.id);
  const staff = await signedIn(app, prisma, 'TENANT_STAFF', tenant.id);
  return { tenant, owner, staff };
}

// Makes a change in a transaction that stays open until the request under test is either waiting for
// one of its locks or has already answered, then commits. `waited` says which of the two it was.
// `meanwhile` runs just before the commit, to look at what others can see at that point.
export async function whileUncommitted<T>(
  prisma: PrismaClient,
  change: (tx: Prisma.TransactionClient) => Promise<unknown>,
  start: () => Promise<T>,
  meanwhile?: () => Promise<unknown>,
): Promise<{ response: T; waited: boolean }> {
  const { pending, waited } = await prisma.$transaction(
    async (tx) => {
      await change(tx);
      const [holder] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      let settled = false;
      const pending = start().finally(() => {
        settled = true;
      });
      let waited = false;
      await vi.waitFor(
        async () => {
          const [{ blocked }] = await prisma.$queryRaw<[{ blocked: number }]>`
            SELECT count(*)::int AS blocked FROM pg_stat_activity
            WHERE ${holder.pid}::int = ANY (pg_blocking_pids(pid))`;
          waited = blocked > 0;
          expect(waited || settled).toBe(true);
        },
        { timeout: 3000, interval: 10 },
      );
      await meanwhile?.();
      return { pending, waited };
    },
    { timeout: 10_000 },
  );
  return { response: await pending, waited };
}

// What the browser does with a signed upload link.
export async function uploadThrough(
  upload: { url: string; headers: Record<string, string> },
  body: Buffer,
): Promise<Response> {
  return fetch(upload.url, { method: 'PUT', headers: upload.headers, body: Uint8Array.from(body) });
}
