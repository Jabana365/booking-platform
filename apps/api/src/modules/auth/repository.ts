// These queries run before a tenant is known, so unlike other tenant-owned data they take no
// TenantContext. Nothing outside this module may use them.
import type { Prisma } from '../../generated/prisma/client.js';

const accountSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  tenantId: true,
  passwordHash: true,
  disabledAt: true,
  tenant: { select: { id: true, slug: true, name: true, status: true } },
} satisfies Prisma.UserSelect;

export type Account = Prisma.UserGetPayload<{ select: typeof accountSelect }>;

export function findAccountByEmail(db: Prisma.TransactionClient, email: string) {
  return db.user.findUnique({ where: { email }, select: accountSelect });
}

// A session is live only while its family has rows and none of them is revoked.
export function findAccountInSession(
  db: Prisma.TransactionClient,
  userId: string,
  familyId: string,
) {
  return db.user.findUnique({
    where: {
      id: userId,
      refreshTokens: { some: { familyId }, none: { familyId, revokedAt: { not: null } } },
    },
    select: accountSelect,
  });
}

export function createRefreshToken(
  db: Prisma.TransactionClient,
  data: { userId: string; familyId: string; tokenHash: string; expiresAt: Date },
) {
  return db.refreshToken.create({ data });
}

export function findRefreshToken(db: Prisma.TransactionClient, tokenHash: string) {
  return db.refreshToken.findUnique({
    where: { tokenHash },
    select: { userId: true, familyId: true, user: { select: { tenantId: true } } },
  });
}

export function deleteRefreshTokensExpiredBefore(
  db: Prisma.TransactionClient,
  userId: string,
  cutoff: Date,
) {
  return db.refreshToken.deleteMany({ where: { userId, expiresAt: { lt: cutoff } } });
}

// Returns how many rows were still unrevoked.
export async function revokeFamily(db: Prisma.TransactionClient, familyId: string): Promise<number> {
  const { count } = await db.refreshToken.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return count;
}
