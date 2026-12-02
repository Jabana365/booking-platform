import type { FastifyInstance, InjectOptions } from 'fastify';
import { onTestFinished } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadEnv, type Env } from '../src/config/env.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createRedis } from '../src/plugins/redis.js';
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
    ...overrides,
  });
}

// Closes itself when the calling test ends, so it must be called from inside a test.
export async function startApp(overrides: Record<string, string> = {}): Promise<FastifyInstance> {
  const env = testEnv(overrides);
  const prisma = createPrisma(env.DATABASE_URL, env.DB_POOL_MAX);
  const redis = createRedis(env.REDIS_URL);
  const app = await buildApp({ env, prisma, redis });
  onTestFinished(async () => {
    await app.close();
    await prisma.$disconnect();
    redis.disconnect();
  });
  return app;
}

// Behaves like a browser on the app's own origin: keeps cookies and sends what writes require.
export function client(app: FastifyInstance) {
  const cookies = new Map<string, string>();
  const { APP_ORIGIN } = testEnv();

  async function request(options: InjectOptions) {
    const response = await app.inject({ ...options, cookies: Object.fromEntries(cookies) });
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
  ) {
    const { csrfToken } = (await get('/api/auth/csrf')).json<{ csrfToken: string }>();
    return request({
      method,
      url,
      headers: {
        origin: APP_ORIGIN,
        'x-csrf-token': csrfToken,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      payload: typeof body === 'object' ? JSON.stringify(body) : body,
    });
  }

  return { get, send, cookies };
}
