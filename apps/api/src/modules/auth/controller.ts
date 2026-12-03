import { changePasswordSchema, loginSchema, noBodySchema } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { Env } from '../../config/env.js';
import { countAccount, principalOf, requireAuth, sessionClaim } from '../../plugins/auth.js';
import { cookieName } from '../../plugins/security.js';
import { clearSessionCookies, setSessionCookies } from './cookies.js';
import { authenticationRequired, type AuthService } from './service.js';

export function authRoutes(
  app: FastifyInstance,
  { env, authService }: { env: Env; authService: AuthService },
): void {
  app.post<{ Body: z.infer<typeof loginSchema> }>(
    '/login',
    { config: { limit: 'credentials' }, schema: { body: loginSchema } },
    async (request, reply) => {
      const { user, cookies } = await authService.login(request.body);
      setSessionCookies(reply, env, cookies);
      return { user };
    },
  );

  // Not guarded: this is how an expired access token gets replaced.
  const refresh = { config: { limit: 'session' as const }, schema: { body: noBodySchema } };
  app.post('/refresh', refresh, async (request, reply) => {
    const session = await authService.refresh(request.cookies[cookieName(env, 'refresh')]);
    if (!session) {
      clearSessionCookies(reply, env);
      throw authenticationRequired();
    }
    setSessionCookies(reply, env, session.cookies);
    return { user: session.user };
  });

  app.post<{ Body: z.infer<typeof changePasswordSchema> }>(
    '/password',
    {
      config: { limit: 'credentials' },
      onRequest: [requireAuth, countAccount],
      schema: { body: changePasswordSchema },
    },
    async (request, reply) => {
      const { user, cookies } = await authService.changePassword(principalOf(request), request.body);
      setSessionCookies(reply, env, cookies);
      return { user };
    },
  );

  app.get('/me', { onRequest: requireAuth }, async (request) => ({
    user: await authService.currentUser(principalOf(request)),
  }));

  // Not guarded: signing out has to work after the access token has expired.
  app.post('/logout', { schema: { body: noBodySchema } }, async (request, reply) => {
    const refreshToken = request.cookies[cookieName(env, 'refresh')];
    await authService.logout(refreshToken, await sessionClaim(request));
    clearSessionCookies(reply, env);
    return reply.code(204).send();
  });
}
