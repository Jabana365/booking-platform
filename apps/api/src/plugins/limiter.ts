import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

export type Verdict = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export class LimiterUnavailable extends Error {}

// A sliding window: one entry for every allowed try, dropped as it grows older than the window.
// A script, so that tries arriving together are counted one by one, on Redis's own clock.
// Answers 0 when the try is allowed, otherwise the milliseconds until the oldest entry leaves.
const SLIDE = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - ARGV[2])
if redis.call('ZCARD', KEYS[1]) < tonumber(ARGV[1]) then
  redis.call('ZADD', KEYS[1], now, ARGV[3])
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return 0
end
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
return oldest[2] + ARGV[2] - now
`;

export type Limiter = ReturnType<typeof createLimiter>;

export function createLimiter(redis: Redis) {
  return {
    // Counts one try against `key` and says whether it fits within `limit` for the window.
    async take(key: string, limit: number, windowMs = 60_000): Promise<Verdict> {
      // Asked while not connected, ioredis would queue the command and keep the request waiting.
      if (redis.status !== 'ready') throw new LimiterUnavailable('Redis is not connected');
      let wait: unknown;
      try {
        wait = await redis.eval(SLIDE, 1, `limit:${key}`, limit, windowMs, randomUUID());
      } catch (cause) {
        throw new LimiterUnavailable('Redis could not count', { cause });
      }
      if (typeof wait !== 'number') throw new LimiterUnavailable('Redis answered no number');
      return wait === 0
        ? { allowed: true }
        : { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(wait / 1000)) };
    },
  };
}
