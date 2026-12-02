import { randomUUID } from 'node:crypto';
import type { loginSchema, SessionUser } from '@booking/shared';
import type { z } from 'zod';
import type { Env } from '../../config/env.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { Principal } from '../../plugins/auth.js';
import { writeAudit } from '../audit/repository.js';
import type { SessionCookies } from './cookies.js';
import { hashPassword, verifyPassword } from './password.js';
import {
  createRefreshToken,
  deleteRefreshTokensExpiredBefore,
  findAccountByEmail,
  findAccountInSession,
  findRefreshToken,
  revokeFamily,
  type Account,
} from './repository.js';
import { hashRefreshToken, newRefreshToken } from './tokens.js';

export function authenticationRequired(): Error {
  return Object.assign(new Error('Authentication required'), { statusCode: 401 });
}

function mayUseAccount({ disabledAt, tenant }: Account): boolean {
  return disabledAt === null && (tenant === null || tenant.status === 'ACTIVE');
}

// Fields are picked one by one so that nothing else on the record can reach a response.
function toSessionUser({ id, email, name, role, tenant }: Account): SessionUser {
  return {
    id,
    email,
    name,
    role,
    tenant: tenant && { id: tenant.id, slug: tenant.slug, name: tenant.name },
  };
}

export type AuthService = Awaited<ReturnType<typeof createAuthService>>;

export async function createAuthService(env: Env, prisma: PrismaClient) {
  const refreshLifetimeMs = env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
  // Unknown emails are verified against this, so that response times do not reveal which exist.
  const decoyHash = await hashPassword(randomUUID());

  async function accountInSession(userId: string, sessionId: string): Promise<Account | null> {
    const account = await findAccountInSession(prisma, userId, sessionId);
    return account && mayUseAccount(account) ? account : null;
  }

  return {
    async login({
      email,
      password,
    }: z.infer<typeof loginSchema>): Promise<{ user: SessionUser; cookies: SessionCookies }> {
      const account = await findAccountByEmail(prisma, email);
      const matches = await verifyPassword(account?.passwordHash ?? decoyHash, password);
      // One answer for every reason, so that it says nothing about the account.
      if (!account || !matches || !mayUseAccount(account)) {
        throw Object.assign(new Error('Invalid email or password'), { statusCode: 401 });
      }

      const sessionId = randomUUID();
      const refresh = newRefreshToken();
      const now = Date.now();
      await prisma.$transaction(async (tx) => {
        // Not sooner: dropping a revoked row while a sibling still works would revive the family.
        await deleteRefreshTokensExpiredBefore(tx, account.id, new Date(now - refreshLifetimeMs));
        await createRefreshToken(tx, {
          userId: account.id,
          familyId: sessionId,
          tokenHash: refresh.hash,
          expiresAt: new Date(now + refreshLifetimeMs),
        });
        await writeAudit(tx, {
          tenantId: account.tenantId,
          actorUserId: account.id,
          action: 'auth.login',
          entityType: 'Session',
          entityId: sessionId,
        });
      });
      return {
        user: toSessionUser(account),
        cookies: { userId: account.id, sessionId, refreshToken: refresh.token },
      };
    },

    // Role and tenant come from the database, so a change applies to tokens already issued.
    async authenticate(userId: string, sessionId: string): Promise<Principal | null> {
      const account = await accountInSession(userId, sessionId);
      return account && { userId, sessionId, role: account.role, tenantId: account.tenantId };
    },

    async currentUser({ userId, sessionId }: Principal): Promise<SessionUser> {
      const account = await accountInSession(userId, sessionId);
      if (!account) throw authenticationRequired();
      return toSessionUser(account);
    },

    async logout(refreshToken: string | undefined): Promise<void> {
      if (refreshToken === undefined) return;
      const token = await findRefreshToken(prisma, hashRefreshToken(refreshToken));
      if (!token) return;
      await prisma.$transaction(async (tx) => {
        // Nothing left to revoke means nothing changes, so there is nothing to record.
        if ((await revokeFamily(tx, token.familyId)) === 0) return;
        await writeAudit(tx, {
          tenantId: token.user.tenantId,
          actorUserId: token.userId,
          action: 'auth.logout',
          entityType: 'Session',
          entityId: token.familyId,
        });
      });
    },
  };
}
