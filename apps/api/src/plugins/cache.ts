import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

const FORGOTTEN_SECONDS = 7 * 24 * 3600;

export type Cache = ReturnType<typeof createCache>;

// Values live in one hash for each generation of their group. Forgetting a group starts a new
// generation, so that a value read from the database before a change can only land where nobody
// looks again. Redis is never needed: whatever goes wrong with it, the value is loaded.
export function createCache(redis: Redis, ttlSeconds: number, warn: (error: unknown) => void) {
  const generationKey = (group: string) => `cache:gen:${group}`;

  async function hashOf(group: string): Promise<string> {
    const key = generationKey(group);
    let generation = await redis.get(key);
    if (generation === null) {
      // Anybody can name a group that holds nothing, such as a business that does not exist, so
      // reading leaves nothing behind for longer than a value would stay.
      await redis.set(key, randomUUID(), 'EX', ttlSeconds, 'NX');
      generation = await redis.get(key);
    }
    return `cache:${group}:${generation}`;
  }

  return {
    // `T` has to survive a round trip through JSON. "Not there" (null) is never kept.
    async read<T>(group: string, field: string, load: () => Promise<T | null>): Promise<T | null> {
      // Asked while not connected, ioredis would queue the command and keep the request waiting.
      if (ttlSeconds === 0 || redis.status !== 'ready') return load();
      let hash: string | undefined;
      try {
        hash = await hashOf(group);
        const stored = await redis.hget(hash, field);
        if (stored !== null) return JSON.parse(stored) as T;
      } catch (error) {
        warn(error);
        hash = undefined;
      }
      const value = await load();
      if (hash === undefined || value === null) return value;
      try {
        // NX: the hash expires so long after it was made, however much is added to it.
        await redis
          .multi()
          .hset(hash, field, JSON.stringify(value))
          .expire(hash, ttlSeconds, 'NX')
          .exec();
      } catch (error) {
        warn(error);
      }
      return value;
    },

    async forget(group: string): Promise<void> {
      try {
        await redis.set(generationKey(group), randomUUID(), 'EX', FORGOTTEN_SECONDS);
      } catch (error) {
        warn(error);
      }
    },
  };
}
