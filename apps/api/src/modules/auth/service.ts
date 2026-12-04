import { randomUUID } from 'node:crypto';
import type { changePasswordSchema, loginSchema, SessionUser } from '@booking/shared';
import type { z } from 'zod';
import type { Env } from '../../config/env.js';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { Principal, SessionClaim } from '../../plugins/auth.js';
import { writeAudit } from '../audit/repository.js';
import type { SessionCookies } from './cookies.js';
import { hashPassword, verifyPassword } from './password.js';
import {
  createRefreshToken,
  deleteRefreshTokensExpiredBefore,
  findAccountByEmail,
  findAccountInSession,
  findRefreshToken,
  findTenantStatus,
  holdFamily,
  markRotated,
  revokeFamily,
  revokeUserSessions,
  updateUserIfUnchanged,
  type Account,
} from './repository.js';
import { hashRefreshToken, newRefreshToken } from './tokens.js';

export function authenticationRequired(): Error {
  return Object.assign(new Error('Authentication required'), { statusCode: 401 });
}

// One answer for every reason, so that it says nothing about the account.
function invalidCredentials(): Error {
  return Object.assign(new Error('Invalid email or password'), { statusCode: 401 });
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

interface SessionRef {
  userId: string;
  familyId: string;
  user: { tenantId: string | null };
}

function auditSession(
  tx: Prisma.TransactionClient,
  action: string,
  { userId, familyId, user }: SessionRef,
) {
  return writeAudit(tx, {
    tenantId: user.tenantId,
    actorUserId: userId,
    action,
    entityType: 'Session',
    entityId: familyId,
  });
}

async function endSession(tx: Prisma.TransactionClient, action: string, session: SessionRef) {
  // Nothing left to revoke means nothing changes, so there is nothing to record.
  if ((await revokeFamily(tx, session.familyId)) === 0) return;
  await auditSession(tx, action, session);
}

// Passwords are verified before the transaction opens, so it starts by writing the user row on
// condition that what was verified still stands. Whatever revokes all of a user's sessions writes
// that row before the tokens, so each waits for the other. Throwing rolls everything back.
async function holdAccount(
  tx: Prisma.TransactionClient,
  account: Account,
  refusal: () => Error,
  change: { passwordHash?: string } = {},
): Promise<void> {
  if (!(await updateUserIfUnchanged(tx, account, change))) throw refusal();
  if (account.tenantId === null) return;
  // A statement of its own, after the wait for the row, so that it sees a suspension committed then.
  const tenant = await findTenantStatus(tx, account.tenantId);
  if (tenant?.status !== 'ACTIVE') throw refusal();
}

export interface SignedIn {
  user: SessionUser;
  cookies: SessionCookies;
}

export type AuthService = Awaited<ReturnType<typeof createAuthService>>;

export async function createAuthService(env: Env, prisma: PrismaClient) {
  const refreshLifetimeMs = env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
  const reuseGraceMs = env.REFRESH_REUSE_GRACE_SECONDS * 1000;
  // Unknown emails are verified against this, so that response times do not reveal which exist.
  const decoyHash = await hashPassword(randomUUID());

  async function issueRefreshToken(
    tx: Prisma.TransactionClient,
    userId: string,
    familyId: string,
  ): Promise<SessionCookies> {
    const { token, hash } = newRefreshToken();
    const expiresAt = new Date(Date.now() + refreshLifetimeMs);
    await createRefreshToken(tx, { userId, familyId, tokenHash: hash, expiresAt });
    return { userId, sessionId: familyId, refreshToken: token };
  }

  async function liveSession({ userId, sessionId }: SessionClaim): Promise<SessionRef | null> {
    const user = await findAccountInSession(prisma, userId, sessionId);
    return user && { userId, familyId: sessionId, user };
  }

  async function accountInSession(userId: string, sessionId: string): Promise<Account | null> {
    const account = await findAccountInSession(prisma, userId, sessionId);
    return account && mayUseAccount(account) ? account : null;
  }

  return {
    async login({ email, password }: z.infer<typeof loginSchema>): Promise<SignedIn> {
      const account = await findAccountByEmail(prisma, email);
      const matches = await verifyPassword(account?.passwordHash ?? decoyHash, password);
      if (!account || !matches || !mayUseAccount(account)) throw invalidCredentials();

      const sessionId = randomUUID();
      const cookies = await prisma.$transaction(async (tx) => {
        await holdAccount(tx, account, invalidCredentials);
        // Not sooner: dropping a revoked row while a sibling still works would revive the family.
        await deleteRefreshTokensExpiredBefore(
          tx,
          account.id,
          new Date(Date.now() - refreshLifetimeMs),
        );
        const issued = await issueRefreshToken(tx, account.id, sessionId);
        await auditSession(tx, 'auth.login', {
          userId: account.id,
          familyId: sessionId,
          user: account,
        });
        return issued;
      });
      return { user: toSessionUser(account), cookies };
    },

    // A refusal is returned rather than thrown: it may have revoked the family, which must commit.
    async refresh(refreshToken: string | undefined): Promise<SignedIn | null> {
      if (refreshToken === undefined) return null;
      const tokenHash = hashRefreshToken(refreshToken);
      return prisma.$transaction(async (tx) => {
        const token = await findRefreshToken(tx, tokenHash);
        if (!token) return null;
        // Claimed before anything is judged: a second request with the same token waits here for
        // the first to commit, and the reads below then see what it left behind.
        const claimed = await markRotated(tx, token.id);
        const account = await findAccountInSession(tx, token.userId, token.familyId);
        if (!account || !mayUseAccount(account)) {
          await endSession(tx, 'auth.refresh_refused', token);
          return null;
        }
        const user = toSessionUser(account);
        if (claimed) {
          const cookies = await issueRefreshToken(tx, account.id, token.familyId);
          await auditSession(tx, 'auth.refresh', token);
          return { user, cookies };
        }

        const current = await findRefreshToken(tx, tokenHash);
        // Unclaimable although never rotated: it has expired.
        if (!current?.rotatedAt) return null;
        if (Date.now() - current.rotatedAt.getTime() >= reuseGraceMs) {
          await endSession(tx, 'auth.refresh_reuse', token);
          return null;
        }
        if (current.expiresAt.getTime() <= Date.now()) return null;
        // Whoever rotated it holds the successor, so only the access token is renewed.
        return { user, cookies: { userId: account.id, sessionId: token.familyId } };
      });
    },

    async changePassword(
      { userId, sessionId }: Principal,
      { currentPassword, newPassword }: z.infer<typeof changePasswordSchema>,
    ): Promise<SignedIn> {
      const account = await accountInSession(userId, sessionId);
      if (!account) throw authenticationRequired();
      if (!(await verifyPassword(account.passwordHash, currentPassword))) {
        throw Object.assign(new Error('Current password is incorrect'), { statusCode: 400 });
      }

      const passwordHash = await hashPassword(newPassword);
      const cookies = await prisma.$transaction(async (tx) => {
        await holdAccount(tx, account, authenticationRequired, { passwordHash });
        // A logout or a reuse revocation writes no user row, so it is waited for here, and what it
        // left is read in a statement of its own.
        await holdFamily(tx, sessionId);
        if (!(await findAccountInSession(tx, userId, sessionId))) throw authenticationRequired();
        await revokeUserSessions(tx, userId);
        const issued = await issueRefreshToken(tx, userId, randomUUID());
        await writeAudit(tx, {
          tenantId: account.tenantId,
          actorUserId: userId,
          action: 'auth.password_changed',
          entityType: 'User',
          entityId: userId,
        });
        return issued;
      });
      return { user: toSessionUser(account), cookies };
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

    // The refresh token names the session. Without a usable one the access token does.
    async logout(refreshToken: string | undefined, access: SessionClaim | null): Promise<void> {
      const session =
        (refreshToken === undefined
          ? null
          : await findRefreshToken(prisma, hashRefreshToken(refreshToken))) ??
        (access && (await liveSession(access)));
      if (!session) return;
      await prisma.$transaction((tx) => endSession(tx, 'auth.logout', session));
    },
  };
}
