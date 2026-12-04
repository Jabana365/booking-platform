import jwt from '@fastify/jwt';
import type { Role } from '@booking/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Env } from '../config/env.js';
import { authenticationRequired, type AuthService } from '../modules/auth/service.js';
import { cookieName } from './security.js';

export interface Principal {
  userId: string;
  sessionId: string;
  role: Role;
  tenantId: string | null;
}

// Who an access token says it is, before the session is looked up.
export type SessionClaim = Pick<Principal, 'userId' | 'sessionId'>;

// What a tenant repository needs: whose rows it may touch.
export interface TenantScope {
  readonly tenantId: string;
}

// A scope that comes from a signed-in member, who is named in the audit log.
export interface TenantContext extends TenantScope {
  readonly userId: string;
}

interface AccessClaims {
  sub: string;
  sid: string;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: AccessClaims;
    user: AccessClaims;
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    authService: AuthService;
  }
  interface FastifyRequest {
    principal: Principal | null;
  }
}

// Needs the cookies that registerSecurity parses, and must run on the root instance before any route.
export async function registerAuth(
  app: FastifyInstance,
  env: Env,
  authService: AuthService,
): Promise<void> {
  await app.register(jwt, {
    secret: env.JWT_ACCESS_SECRET,
    cookie: { cookieName: cookieName(env, 'access'), signed: false },
    sign: { algorithm: 'HS256', expiresIn: env.ACCESS_TOKEN_TTL },
    // A bearer header would be a second way in, one that none of the cookie protections cover.
    verify: { algorithms: ['HS256'], onlyCookie: true, requiredClaims: ['sub', 'sid', 'exp'] },
  });
  app.decorate('authService', authService);
  app.decorateRequest('principal', null);
}

export async function sessionClaim(request: FastifyRequest): Promise<SessionClaim | null> {
  // Some verification failures carry no status and would surface as 500. They all mean the same.
  const claims = await request.jwtVerify<AccessClaims>().catch(() => null);
  return claims && { userId: claims.sub, sessionId: claims.sid };
}

// Guards run in onRequest, before the body is read: a stranger is told nothing about what a route
// expects.
export async function requireAuth(request: FastifyRequest): Promise<void> {
  const claim = await sessionClaim(request);
  request.principal =
    claim && (await request.server.authService.authenticate(claim.userId, claim.sessionId));
  principalOf(request);
}

export function principalOf(request: FastifyRequest): Principal {
  if (!request.principal) throw authenticationRequired();
  return request.principal;
}

export function forbidden(): Error {
  return Object.assign(new Error('You do not have access to this resource'), { statusCode: 403 });
}

export function requireRole(...roles: Role[]) {
  return async (request: FastifyRequest): Promise<void> => {
    if (!roles.includes(principalOf(request).role)) throw forbidden();
  };
}

// For a tenant found by its public slug. The value is checked at run time: Prisma drops a filter
// whose value is undefined, which would open every tenant's rows.
export function publicScope(tenantId: string | null | undefined): TenantScope {
  if (typeof tenantId !== 'string' || tenantId === '') {
    throw new Error('A public scope needs a tenant');
  }
  return { tenantId };
}

// Both counts need to know who is asking, so they run after requireAuth.
export async function countAccount(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await request.server.rateLimits.account(request, reply, principalOf(request).userId);
}

async function countBusiness(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await request.server.rateLimits.business(request, reply, tenantContext(request).tenantId);
}

export const memberOnly = [requireAuth, requireRole('TENANT_OWNER', 'TENANT_STAFF'), countBusiness];
export const ownerOnly = [requireAuth, requireRole('TENANT_OWNER'), countBusiness];

export function tenantContext(request: FastifyRequest): TenantContext {
  const { tenantId, userId } = principalOf(request);
  if (tenantId === null) throw forbidden();
  return { tenantId, userId };
}
