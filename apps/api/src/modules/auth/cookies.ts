import type { FastifyReply } from 'fastify';
import type { Env } from '../../config/env.js';
import { cookieName } from '../../plugins/security.js';

const locked = { httpOnly: true, secure: true, sameSite: 'strict' } as const;
const accessCookie = { ...locked, path: '/' };
// The refresh token is sent only to the routes that use it.
const refreshCookie = { ...locked, path: '/api/auth' };

export interface SessionCookies {
  userId: string;
  sessionId: string;
  // Left out when only the access token is renewed.
  refreshToken?: string;
}

export function setSessionCookies(
  reply: FastifyReply,
  env: Env,
  { userId, sessionId, refreshToken }: SessionCookies,
): void {
  const accessToken = reply.server.jwt.sign({ sub: userId, sid: sessionId });
  reply.setCookie(cookieName(env, 'access'), accessToken, {
    ...accessCookie,
    maxAge: env.ACCESS_TOKEN_TTL,
  });
  if (refreshToken !== undefined) {
    reply.setCookie(cookieName(env, 'refresh'), refreshToken, {
      ...refreshCookie,
      maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60,
    });
  }
}

// Browsers ignore a prefixed cookie, even an expiring one, that lacks the attributes its name demands.
export function clearSessionCookies(reply: FastifyReply, env: Env): void {
  reply.clearCookie(cookieName(env, 'access'), accessCookie);
  reply.clearCookie(cookieName(env, 'refresh'), refreshCookie);
}
