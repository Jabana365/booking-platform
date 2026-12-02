import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createRedis } from '../src/plugins/redis.js';
import { testDatabaseUrl, testRedisUrl } from './test-env.js';

// Nothing listens on port 1, so connections are refused.
const unreachable = {
  database: { DATABASE_URL: 'postgresql://postgres@127.0.0.1:1/booking_test' },
  redis: { REDIS_URL: 'redis://127.0.0.1:1' },
};

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function startApp(overrides: Record<string, string> = {}): Promise<FastifyInstance> {
  const env = loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: testDatabaseUrl,
    REDIS_URL: testRedisUrl,
    ...overrides,
  });
  const prisma = createPrisma(env.DATABASE_URL, env.DB_POOL_MAX);
  const redis = createRedis(env.REDIS_URL);
  const app = await buildApp({ env, prisma, redis });
  cleanups.push(async () => {
    await app.close();
    await prisma.$disconnect();
    redis.disconnect();
  });
  return app;
}

describe('health and readiness', () => {
  it('reports healthy', async () => {
    const response = await (await startApp()).inject('/api/health');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('reports ready', async () => {
    const response = await (await startApp()).inject('/api/ready');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ready', checks: { database: 'up', redis: 'up' } });
  });

  it.each(['database', 'redis'] as const)('answers 503 quickly when %s is down', async (name) => {
    const app = await startApp(unreachable[name]);
    const started = Date.now();
    const response = await app.inject('/api/ready');
    expect(Date.now() - started).toBeLessThan(3000);
    expect(response.statusCode).toBe(503);
    const other = name === 'database' ? 'redis' : 'database';
    expect(response.json()).toEqual({
      status: 'not_ready',
      checks: { [name]: 'down', [other]: 'up' },
    });
    expect((await app.inject('/api/health')).statusCode).toBe(200);
  });
});

describe('errors', () => {
  it('returns the error shape for unknown routes', async () => {
    const response = await (await startApp()).inject('/api/nope');
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  it('does not leak internal errors', async () => {
    const app = await startApp();
    app.get('/api/boom', () => {
      throw new Error('s3cretdetail');
    });
    const response = await app.inject('/api/boom');
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: { code: 'INTERNAL', message: 'Internal server error' },
    });
  });

  it('keeps the status of a client error and uses a stable code', async () => {
    const app = await startApp();
    app.post('/api/echo', (request) => request.body);
    const response = await app.inject({
      method: 'POST',
      url: '/api/echo',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('BAD_REQUEST');
  });
});

describe('proxy trust', () => {
  async function clientIp(remoteAddress: string) {
    const app = await startApp({ TRUST_PROXY: '10.0.0.1' });
    app.get('/api/ip', (request) => ({ ip: request.ip }));
    const response = await app.inject({
      url: '/api/ip',
      remoteAddress,
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    return response.json().ip;
  }

  it('ignores X-Forwarded-For from an untrusted peer', async () => {
    expect(await clientIp('192.0.2.1')).toBe('192.0.2.1');
  });

  it('honours X-Forwarded-For from the trusted proxy', async () => {
    expect(await clientIp('10.0.0.1')).toBe('203.0.113.9');
  });
});
