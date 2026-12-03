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

// Locks the user row until commit, provided the password is still the one that was verified and the
// user has not been disabled.
export async function updateUserIfUnchanged(
  db: Prisma.TransactionClient,
  { id, passwordHash }: Pick<Account, 'id' | 'passwordHash'>,
  change: { passwordHash?: string },
): Promise<boolean> {
  const { count } = await db.user.updateMany({
    where: { id, passwordHash, disabledAt: null },
    data: { ...change, updatedAt: new Date() },
  });
  return count === 1;
}

export function findTenantStatus(db: Prisma.TransactionClient, tenantId: string) {
  return db.tenant.findUnique({ where: { id: tenantId }, select: { status: true } });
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
    select: {
      id: true,
      userId: true,
      familyId: true,
      rotatedAt: true,
      expiresAt: true,
      user: { select: { tenantId: true } },
    },
  });
}

// True for the one caller that gets to replace this token.
export async function markRotated(db: Prisma.TransactionClient, id: string): Promise<boolean> {
  const now = new Date();
  const { count } = await db.refreshToken.updateMany({
    where: { id, rotatedAt: null, revokedAt: null, expiresAt: { gt: now } },
    data: { rotatedAt: now },
  });
  return count === 1;
}

export function deleteRefreshTokensExpiredBefore(
  db: Prisma.TransactionClient,
  userId: string,
  cutoff: Date,
) {
  return db.refreshToken.deleteMany({ where: { userId, expiresAt: { lt: cutoff } } });
}

// Waits for any revocation of the family that is not committed yet.
export function holdFamily(db: Prisma.TransactionClient, familyId: string) {
  return db.refreshToken.updateMany({
    where: { familyId, revokedAt: null },
    data: { updatedAt: new Date() },
  });
}

// Returns how many rows were still unrevoked.
export async function revokeFamily(db: Prisma.TransactionClient, familyId: string): Promise<number> {
  const { count } = await db.refreshToken.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return count;
}

// Call only after writing the user row, or a session being created at the same moment survives.
export function revokeUserSessions(db: Prisma.TransactionClient, userId: string) {
  return db.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
