import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { closeRedis, createRedis } from '../src/plugins/redis.js';
import { createShutdown } from '../src/shutdown.js';
import { testRedisUrl } from './test-env.js';

describe('createShutdown', () => {
  it('finishes the in-flight request, closes once and exits 0', async () => {
    const app = Fastify();
    let entered: () => void = () => {};
    const inHandler = new Promise<void>((resolve) => (entered = resolve));
    app.get('/slow', async () => {
      entered();
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { done: true };
    });
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const closer = vi.fn(async () => {});
    const exit = vi.fn();
    const shutdown = createShutdown({ app, closers: [closer], exit, timeoutMs: 3000 });

    const pending = fetch(`${address}/slow`);
    await inHandler;
    await Promise.all([shutdown(), shutdown()]);

    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ done: true });
    expect(closer).toHaveBeenCalledTimes(1);
    expect(exit.mock.calls).toEqual([[0]]);
  });

  it('exits 1 when closing hangs', async () => {
    const exit = vi.fn();
    const hang = () => new Promise<void>(() => {});
    await createShutdown({ app: Fastify(), closers: [hang], exit, timeoutMs: 50 })();
    expect(exit.mock.calls).toEqual([[1]]);
  });

  it('exits 1 when a resource fails to close, after trying the others', async () => {
    const exit = vi.fn();
    const other = vi.fn(async () => {});
    const failing = async () => {
      throw new Error('nope');
    };
    await createShutdown({ app: Fastify(), closers: [failing, other], exit })();
    expect(other).toHaveBeenCalledTimes(1);
    expect(exit.mock.calls).toEqual([[1]]);
  });
});

describe('closeRedis', () => {
  it.each([testRedisUrl, 'redis://127.0.0.1:1'])('closes promptly for %s', async (url) => {
    const redis = createRedis(url);
    await redis.ping().catch(() => {});
    await closeRedis(redis);
    await vi.waitFor(() => expect(redis.status).toBe('end'));
  });
});
