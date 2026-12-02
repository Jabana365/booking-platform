import { loginSchema } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { Env } from '../../config/env.js';
import { principalOf, requireAuth } from '../../plugins/auth.js';
import { cookieName } from '../../plugins/security.js';
import { clearSessionCookies, setSessionCookies } from './cookies.js';
import type { AuthService } from './service.js';

export function authRoutes(
  app: FastifyInstance,
  { env, authService }: { env: Env; authService: AuthService },
): void {
  app.post<{ Body: z.infer<typeof loginSchema> }>(
    '/login',
    { schema: { body: loginSchema } },
    async (request, reply) => {
      const { user, cookies } = await authService.login(request.body);
      setSessionCookies(reply, env, cookies);
      return { user };
    },
  );

  app.get('/me', { preHandler: requireAuth }, async (request) => ({
    user: await authService.currentUser(principalOf(request)),
  }));

  // Not guarded: signing out has to work after the access token has expired.
  app.post('/logout', async (request, reply) => {
    await authService.logout(request.cookies[cookieName(env, 'refresh')]);
    clearSessionCookies(reply, env);
    return reply.code(204).send();
  });
}
