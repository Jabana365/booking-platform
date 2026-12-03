import { Redis } from 'ioredis';

export function createRedis(url: string): Redis {
  // Fail commands quickly when Redis is unreachable instead of queueing requests behind it.
  const redis = new Redis(url, {
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    commandTimeout: 1000,
    // A Redis that stops answering leaves its connection looking ready, so that every command
    // after it would wait out its own time. The connection is dropped instead, and is not ready
    // again until Redis answers on a new one. Shorter than a command's time, so that it is gone
    // before anything that waited on it carries on.
    socketTimeout: 800,
  });
  // ioredis reconnects by itself; a listener keeps connection errors from being reported as unhandled.
  redis.on('error', () => {});
  return redis;
}

export async function closeRedis(redis: Redis): Promise<void> {
  // QUIT needs a live connection; otherwise just stop the reconnect loop.
  if (redis.status === 'ready') await redis.quit();
  else redis.disconnect();
}
