import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCache } from '../src/plugins/cache.js';
import { createRedis } from '../src/plugins/redis.js';
import { testRedisUrl } from './test-env.js';

const redis = createRedis(testRedisUrl);
const warn = vi.fn();
const cache = createCache(redis, 60, warn);

beforeAll(async () => {
  await once(redis, 'ready');
});
afterAll(() => redis.disconnect());

const loading = <T>(value: T) => vi.fn(() => Promise.resolve(value));

describe('the cache', () => {
  it('loads once, and again for another field or group', async () => {
    const group = randomUUID();
    const load = loading({ name: 'first' });

    await cache.read(group, 'a', load);

    expect(await cache.read(group, 'a', load)).toEqual({ name: 'first' });
    expect(load).toHaveBeenCalledTimes(1);
    await cache.read(group, 'b', load);
    await cache.read(randomUUID(), 'a', load);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('loads again once the group is forgotten', async () => {
    const group = randomUUID();
    await cache.read(group, 'a', loading('old'));

    await cache.forget(group);

    expect(await cache.read(group, 'a', loading('new'))).toBe('new');
  });

  // The change that forgets may commit while an older value is still on its way from the database.
  it('never serves a value that was being loaded when the group was forgotten', async () => {
    const group = randomUUID();
    let arrive: (value: string) => void = () => {};
    const slow = new Promise<string>((resolve) => (arrive = resolve));
    const held = cache.read(group, 'a', () => slow);
    await vi.waitFor(async () => expect(await redis.exists(`cache:gen:${group}`)).toBe(1));

    await cache.forget(group);
    arrive('old');

    expect(await held).toBe('old');
    expect(await cache.read(group, 'a', loading('new'))).toBe('new');
  });

  it('keeps no "not there"', async () => {
    const group = randomUUID();
    const load = loading(null);

    expect(await cache.read(group, 'a', load)).toBeNull();
    expect(await cache.read(group, 'a', load)).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('gives every key it writes a time to live', async () => {
    const group = randomUUID();

    await cache.read(group, 'a', loading('value'));

    const generation = await redis.get(`cache:gen:${group}`);
    // A generation made by reading lives no longer than the value: anybody can name a new group.
    for (const key of [`cache:gen:${group}`, `cache:${group}:${generation}`]) {
      const lives = await redis.ttl(key);
      expect(lives, key).toBeGreaterThan(0);
      expect(lives, key).toBeLessThanOrEqual(60);
    }

    await cache.forget(group);

    const days = 7 * 24 * 3600;
    const lives = await redis.ttl(`cache:gen:${group}`);
    expect(lives).toBeGreaterThan(days - 60);
    expect(lives).toBeLessThanOrEqual(days);
  });

  it('keeps a value no longer than its time to live, however often it is added to', async () => {
    const group = randomUUID();
    await cache.read(group, 'a', loading('a'));
    const hash = `cache:${group}:${await redis.get(`cache:gen:${group}`)}`;
    await redis.expire(hash, 5);

    await cache.read(group, 'b', loading('b'));

    expect(await redis.ttl(hash)).toBeLessThanOrEqual(5);
  });

  it('is left out when its time to live is nothing', async () => {
    const off = createCache(redis, 0, warn);
    const group = randomUUID();
    const load = loading('value');

    await off.read(group, 'a', load);
    await off.read(group, 'a', load);

    expect(load).toHaveBeenCalledTimes(2);
    expect(await redis.exists(`cache:gen:${group}`)).toBe(0);
  });

  it('loads from the database at once when Redis is away, and says so when it cannot forget', async () => {
    const gone = createRedis(testRedisUrl);
    gone.disconnect();
    const warned = vi.fn();
    const away = createCache(gone, 60, warned);
    const started = Date.now();

    expect(await away.read(randomUUID(), 'a', loading('value'))).toBe('value');
    await expect(away.forget(randomUUID())).resolves.toBeUndefined();

    expect(Date.now() - started).toBeLessThan(100);
    expect(warned).toHaveBeenCalled();
  });

  // Whatever went wrong with Redis, a failure of the load itself belongs to the caller.
  it('passes on a failure to load', async () => {
    const failing = () => Promise.reject(new Error('database is down'));

    await expect(cache.read(randomUUID(), 'a', failing)).rejects.toThrow('database is down');
  });
});
