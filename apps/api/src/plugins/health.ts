import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { PrismaClient } from '../generated/prisma/client.js';

const CHECK_TIMEOUT_MS = 2000;

async function probe(
  name: string,
  run: () => PromiseLike<unknown>,
  log: FastifyBaseLogger,
): Promise<'up' | 'down'> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      run(),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), CHECK_TIMEOUT_MS);
      }),
    ]);
    return 'up';
  } catch (error) {
    log.warn({ err: error, check: name }, 'readiness check failed');
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}

export function healthRoutes(
  app: FastifyInstance,
  { prisma, redis }: { prisma: PrismaClient; redis: Redis },
): void {
  app.get('/health', () => ({ status: 'ok' }));

  app.get('/ready', async (request, reply) => {
    // Reading a table (not just pinging) also proves the migrations have been applied.
    const [database, cache] = await Promise.all([
      probe('database', () => prisma.tenant.findFirst({ select: { id: true } }), request.log),
      probe('redis', () => redis.ping(), request.log),
    ]);
    const ready = database === 'up' && cache === 'up';
    return reply
      .code(ready ? 200 : 503)
      .send({ status: ready ? 'ready' : 'not_ready', checks: { database, redis: cache } });
  });
}
