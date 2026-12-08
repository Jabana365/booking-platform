import { once } from 'node:events';
import { isIPv6 } from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import type { Env } from '../config/env.js';
import { createLimiter, LimiterUnavailable } from './limiter.js';

const STRIPE_PER_MIN = 300;

type Count = (request: FastifyRequest, reply: FastifyReply, id: string) => Promise<void>;

declare module 'fastify' {
  interface FastifyContextConfig {
    // 'credentials' guards a password, so it is refused when it cannot be counted.
    limit?: 'credentials' | 'session' | 'public-write';
  }
  interface FastifyInstance {
    rateLimits: { account: Count; business: Count };
  }
}

// An IPv6 network is handed out 64 bits at a time, so one holder has addresses without end: they
// are counted together. An IPv4 address written the IPv6 way is counted by itself.
function countedAs(ip: string): string {
  if (!isIPv6(ip)) return ip;
  // The URL parser writes every IPv6 address one way, leaving only "::" to fill in.
  const written = new URL(`http://[${ip.replace(/%.*/, '')}]`).hostname.slice(1, -1);
  const [head = [], tail = []] = written.split('::').map((part) => part.split(':').filter(Boolean));
  const zeros = Array<string>(8 - head.length - tail.length).fill('0');
  const groups = [...head, ...zeros, ...tail];
  const mapped = groups.slice(0, 6).join(':') === '0:0:0:0:0:ffff';
  return mapped ? groups.join(':') : `${groups.slice(0, 4).join(':')}::/64`;
}

// Counting starts with the first request, not whenever Redis happens to have connected. An
// unreachable Redis does not hold the start up for long.
async function firstConnection(redis: Redis): Promise<void> {
  if (redis.status === 'ready') return;
  await once(redis, 'ready', { signal: AbortSignal.timeout(2000) }).catch(() => {});
}

// Must run on the root instance before any route, and before any check that refuses a request,
// so that refused tries are counted too.
export async function registerLimits(app: FastifyInstance, env: Env, redis: Redis): Promise<void> {
  const limiter = createLimiter(redis);
  await firstConnection(redis);

  async function count(
    request: FastifyRequest,
    reply: FastifyReply,
    key: string,
    perMinute: number,
    uncounted: 'allow' | 'refuse' = 'allow',
  ): Promise<void> {
    let verdict;
    try {
      verdict = await limiter.take(key, perMinute);
    } catch (error) {
      if (uncounted === 'refuse' || !(error instanceof LimiterUnavailable)) throw error;
      // A lost connection is logged where it happens; a command that failed is not.
      if (error.cause) request.log.warn({ err: error }, 'request not counted');
      return;
    }
    if (verdict.allowed) return;
    reply.header('retry-after', verdict.retryAfterSeconds);
    throw Object.assign(new Error('Too many requests, please try again later'), { statusCode: 429 });
  }

  app.decorate('rateLimits', {
    account: (request, reply, userId) =>
      count(request, reply, `account:${userId}`, env.RATE_LIMIT_AUTH_PER_MIN, 'refuse'),
    business: (request, reply, tenantId) =>
      count(request, reply, `tenant:${tenantId}`, env.RATE_LIMIT_TENANT_PER_MIN),
  } satisfies FastifyInstance['rateLimits']);

  app.addHook('onRequest', async (request, reply) => {
    const { url, config } = request.routeOptions;
    // The container's own health checks must never be refused.
    if (url === '/api/health' || url === '/api/ready') return;
    const ip = countedAs(request.ip);
    // Stripe sends from a few addresses, many events at a time, and sends a refused one again
    // later: it is counted apart from visitors, generously. Still counted, because anybody can
    // call the address, and checking a signature costs a hash of the whole body.
    if (url === '/api/stripe/webhook') {
      await count(request, reply, `stripe:${ip}`, STRIPE_PER_MIN);
      return;
    }
    await count(request, reply, `ip:${ip}`, env.RATE_LIMIT_IP_PER_MIN);
    if (config.limit === 'public-write') {
      await count(request, reply, `write:${ip}`, env.RATE_LIMIT_BOOKING_PER_MIN);
      // What one business is sent from every address together, apart from its members' requests.
      // Its pages are counted by address alone: one visit reads several times.
      const { tenantSlug } = request.params as { tenantSlug?: string };
      if (tenantSlug !== undefined) {
        await count(request, reply, `slug:${tenantSlug}`, env.RATE_LIMIT_TENANT_PER_MIN);
      }
    } else if (config.limit) {
      const uncounted = config.limit === 'credentials' ? 'refuse' : 'allow';
      await count(request, reply, `auth:${url}:${ip}`, env.RATE_LIMIT_AUTH_PER_MIN, uncounted);
    }
  });
}
