import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLimiter, LimiterUnavailable } from '../src/plugins/limiter.js';
import { createRedis } from '../src/plugins/redis.js';
import { testRedisUrl } from './test-env.js';

const redis = createRedis(testRedisUrl);
const limiter = createLimiter(redis);

beforeAll(async () => {
  await once(redis, 'ready');
});
afterAll(() => redis.disconnect());

const allowed = async (key: string, limit: number, windowMs?: number) =>
  (await limiter.take(key, limit, windowMs)).allowed;

describe('the limiter', () => {
  it('allows up to the limit, then says how long to wait', async () => {
    const key = randomUUID();

    for (let n = 0; n < 3; n += 1) expect(await allowed(key, 3)).toBe(true);
    const refused = await limiter.take(key, 3);

    if (refused.allowed) throw new Error('the fourth try was allowed');
    expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);
    expect(await allowed(randomUUID(), 3)).toBe(true);
  });

  it('allows again once the window has passed, however often it was asked meanwhile', async () => {
    const key = randomUUID();
    for (let n = 0; n < 3; n += 1) await limiter.take(key, 3, 300);
    for (let n = 0; n < 5; n += 1) expect(await allowed(key, 3, 300)).toBe(false);

    await sleep(350);

    expect(await allowed(key, 3, 300)).toBe(true);
  });

  it('slides: each try leaves the window on its own', async () => {
    const key = randomUUID();
    await limiter.take(key, 2, 400);
    await sleep(250);
    await limiter.take(key, 2, 400);

    await sleep(200);

    expect(await allowed(key, 2, 400)).toBe(true);
    expect(await allowed(key, 2, 400)).toBe(false);
  });

  it('counts tries that arrive together one by one', async () => {
    const key = randomUUID();

    const verdicts = await Promise.all(Array.from({ length: 20 }, () => allowed(key, 5)));

    expect(verdicts.filter(Boolean)).toHaveLength(5);
  });

  it('leaves no key behind for longer than the window', async () => {
    const key = randomUUID();

    await limiter.take(key, 3, 5000);

    const ttl = await redis.pttl(`limit:${key}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(5000);
  });

  it('says at once that it cannot count when Redis is away', async () => {
    const gone = createRedis(testRedisUrl);
    gone.disconnect();
    const started = Date.now();

    await expect(createLimiter(gone).take(randomUUID(), 1)).rejects.toBeInstanceOf(
      LimiterUnavailable,
    );

    expect(Date.now() - started).toBeLessThan(100);
  });
});
