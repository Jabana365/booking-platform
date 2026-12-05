import Fastify, { type FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { Env } from './config/env.js';
import type { PrismaClient } from './generated/prisma/client.js';
import { authRoutes } from './modules/auth/controller.js';
import { createAuthService } from './modules/auth/service.js';
import { bookingRoutes } from './modules/bookings/controller.js';
import { inquiryRoutes } from './modules/inquiries/controller.js';
import { packageRoutes } from './modules/packages/controller.js';
import { photoRoutes } from './modules/photos/controller.js';
import { slotRoutes } from './modules/slots/controller.js';
import { staffRoutes } from './modules/staff/controller.js';
import { storefrontRoutes } from './modules/storefront/controller.js';
import { tenantRoutes } from './modules/tenants/controller.js';
import { registerAuth } from './plugins/auth.js';
import { createCache } from './plugins/cache.js';
import { frameworkError, registerErrorHandlers } from './plugins/errors.js';
import { healthRoutes } from './plugins/health.js';
import { registerSecurity } from './plugins/security.js';
import { createStorage } from './plugins/storage.js';
import { registerValidation } from './plugins/validation.js';

export async function buildApp({
  env,
  prisma,
  redis,
}: {
  env: Env;
  prisma: PrismaClient;
  redis: Redis;
}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: env.LOG_LEVEL },
    // Every request body here is a short JSON document, and the container is small.
    bodyLimit: 64 * 1024,
    frameworkErrors: frameworkError,
    trustProxy: env.TRUST_PROXY.length > 0 ? env.TRUST_PROXY : false,
  });

  redis.on('error', (error) => app.log.warn({ err: error }, 'redis connection error'));
  registerErrorHandlers(app);
  registerValidation(app);
  await registerSecurity(app, env, redis);
  const authService = await createAuthService(env, prisma);
  const cache = createCache(redis, env.CATALOG_CACHE_TTL_SECONDS, (error) =>
    app.log.warn({ err: error }, 'catalog cache failed'),
  );
  const storage = env.storage === null ? null : createStorage(env.storage);
  await registerAuth(app, env, authService);
  // Caddy forwards /api/* unchanged, so the routes carry the prefix themselves.
  await app.register(healthRoutes, { prefix: '/api', prisma, redis });
  await app.register(authRoutes, { prefix: '/api/auth', env, authService });
  await app.register(tenantRoutes, { prefix: '/api/admin', prisma, cache });
  await app.register(staffRoutes, { prefix: '/api', prisma, cache });
  await app.register(packageRoutes, { prefix: '/api', prisma, cache, storage });
  await app.register(photoRoutes, {
    prefix: '/api',
    prisma,
    cache,
    storage,
    maxBytes: env.UPLOAD_MAX_BYTES,
  });
  await app.register(slotRoutes, { prefix: '/api', prisma });
  await app.register(bookingRoutes, { prefix: '/api', prisma });
  await app.register(inquiryRoutes, { prefix: '/api', prisma });
  await app.register(storefrontRoutes, {
    prefix: '/api',
    prisma,
    cache,
    origin: env.APP_ORIGIN,
    storage,
  });

  return app;
}
