import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import csrf from '@fastify/csrf-protection';
import helmet from '@fastify/helmet';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { Env } from '../config/env.js';
import { registerLimits } from './limits.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    // Only for callers that cannot hold a token and prove themselves another way.
    csrf?: false;
  }
}

const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

export function cookieName(env: Env, kind: 'access' | 'csrf' | 'refresh'): string {
  // Browsers drop a prefixed cookie that is not set over https, so local http goes without.
  if (!env.APP_ORIGIN.startsWith('https:')) return kind;
  // __Host- demands Path=/, and the refresh cookie is limited to /api/auth.
  return `${kind === 'refresh' ? '__Secure-' : '__Host-'}${kind}`;
}

// Must run on the root instance before any route, so that nothing escapes these hooks.
export async function registerSecurity(
  app: FastifyInstance,
  env: Env,
  redis: Redis,
): Promise<void> {
  const allowedOrigins = [env.APP_ORIGIN, ...env.CORS_ORIGINS];

  // Responses carry session data, so nothing along the way may keep a copy.
  app.addHook('onRequest', (_request, reply, done) => {
    reply.header('cache-control', 'no-store');
    done();
  });
  await app.register(helmet, {
    // The API serves only JSON: nothing in a response should ever load or be framed.
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    },
  });
  await app.register(cors, {
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    // Strict mode answers a malformed preflight in plain text, outside the API's error shape.
    strictPreflight: false,
  });
  await app.register(cookie, { secret: env.COOKIE_SECRET });
  await registerLimits(app, env, redis);
  await app.register(csrf, {
    cookieKey: cookieName(env, 'csrf'),
    cookieOpts: { path: '/', httpOnly: true, secure: true, sameSite: 'strict', signed: true },
    // The default also accepts a body field, which a cross-site form can send; a header it cannot.
    getToken: (request) => {
      const token = request.headers['x-csrf-token'];
      return typeof token === 'string' ? token : undefined;
    },
  });

  app.addHook('onRequest', (request, reply, done) => {
    if (safeMethods.has(request.method) || request.routeOptions.config.csrf === false) {
      return done();
    }
    const { origin } = request.headers;
    if (origin === undefined || !allowedOrigins.includes(origin)) {
      return done(Object.assign(new Error('Origin not allowed'), { statusCode: 403 }));
    }
    app.csrfProtection(request, reply, done);
  });

  app.get('/api/auth/csrf', (_request, reply) => ({ csrfToken: reply.generateCsrf() }));
}
