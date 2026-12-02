import { Redis } from 'ioredis';

export function createRedis(url: string): Redis {
  // Fail commands quickly when Redis is unreachable instead of queueing requests behind it.
  const redis = new Redis(url, { maxRetriesPerRequest: 1, connectTimeout: 2000, commandTimeout: 1000 });
  // ioredis reconnects by itself; a listener keeps connection errors from being reported as unhandled.
  redis.on('error', () => {});
  return redis;
}

export async function closeRedis(redis: Redis): Promise<void> {
  // QUIT needs a live connection; otherwise just stop the reconnect loop.
  if (redis.status === 'ready') await redis.quit();
  else redis.disconnect();
}
