import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createCache } from '../src/plugins/cache.js';
import { createLimiter, LimiterUnavailable } from '../src/plugins/limiter.js';
import { createRedis } from '../src/plugins/redis.js';
import { testRedisUrl } from './test-env.js';

// A way to the test Redis that can stop carrying anything while every connection stays open, as
// with a frozen process or a lost route.
async function silenceable() {
  const { hostname, port } = new URL(testRedisUrl);
  const sockets: Socket[] = [];
  const way = { url: '', silent: false };
  const server = createServer((near) => {
    const far = connect(Number(port), hostname);
    for (const [from, to] of [
      [near, far],
      [far, near],
    ] as const) {
      sockets.push(from);
      from.on('data', (bytes) => {
        if (!way.silent) to.write(bytes);
      });
      from.on('error', () => {});
      from.on('close', () => to.destroy());
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  way.url = `redis://127.0.0.1:${(server.address() as AddressInfo).port}`;
  onTestFinished(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return way;
}

describe('a Redis that stops answering', () => {
  it('costs the command that finds out its wait, and no other, until it answers again', async () => {
    const way = await silenceable();
    const redis = createRedis(way.url);
    onTestFinished(() => redis.disconnect());
    await once(redis, 'ready');
    const cache = createCache(redis, 30, () => {});
    const limiter = createLimiter(redis);
    const group = randomUUID();
    const read = (value: string) => cache.read(group, 'a', () => Promise.resolve(value));

    way.silent = true;
    expect(await read('found out')).toBe('found out');

    // Long enough to take in the tries at connecting again.
    for (let n = 0; n < 8; n += 1) {
      const started = Date.now();
      expect(await read('loaded')).toBe('loaded');
      await expect(limiter.take(randomUUID(), 1)).rejects.toBeInstanceOf(LimiterUnavailable);
      expect(Date.now() - started).toBeLessThan(100);
      await sleep(350);
    }

    way.silent = false;
    await vi.waitFor(() => expect(redis.status).toBe('ready'), { timeout: 10_000 });
    expect(await read('first')).toBe('first');
    expect(await read('second')).toBe('first');
  }, 30_000);
});
