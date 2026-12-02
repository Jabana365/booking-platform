// Provisioning acts on any tenant, so unlike other tenant-owned data these queries take no
// TenantContext. Only SUPER_ADMIN provisioning may use them.
import { Prisma, type $Enums } from '../../generated/prisma/client.js';

const tenantSelect = {
  id: true,
  slug: true,
  name: true,
  status: true,
  contactEmail: true,
  timezone: true,
  currency: true,
  brandColor: true,
  createdAt: true,
} satisfies Prisma.TenantSelect;

const userSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  disabledAt: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

export function createTenant(
  db: Prisma.TransactionClient,
  data: Pick<Prisma.TenantCreateInput, 'slug' | 'name' | 'contactEmail' | 'timezone' | 'currency'>,
) {
  return db.tenant.create({ data, select: tenantSelect });
}

export function createUser(
  db: Prisma.TransactionClient,
  data: {
    tenantId: string | null;
    role: $Enums.Role;
    email: string;
    name: string;
    passwordHash: string;
  },
) {
  return db.user.create({ data, select: userSelect });
}

export function findUserByEmail(db: Prisma.TransactionClient, email: string) {
  return db.user.findUnique({ where: { email }, select: { role: true } });
}

export function listTenants(db: Prisma.TransactionClient) {
  return db.tenant.findMany({ orderBy: { createdAt: 'asc' }, select: tenantSelect });
}

export function findTenant(db: Prisma.TransactionClient, id: string) {
  return db.tenant.findUnique({ where: { id }, select: tenantSelect });
}

// True for the one caller whose write took the tenant from one status to the other.
export async function moveTenantStatus(
  db: Prisma.TransactionClient,
  id: string,
  from: $Enums.TenantStatus,
  to: $Enums.TenantStatus,
): Promise<boolean> {
  const { count } = await db.tenant.updateMany({
    where: { id, status: from },
    data: { status: to },
  });
  return count === 1;
}

// Writing the user rows makes this wait for any login that has read the old tenant status, and only
// then are its tokens there to revoke. The order of the two writes is what matters.
export async function revokeTenantSessions(
  db: Prisma.TransactionClient,
  tenantId: string,
): Promise<void> {
  await db.user.updateMany({ where: { tenantId }, data: { updatedAt: new Date() } });
  await db.refreshToken.updateMany({
    where: { user: { tenantId }, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export function isDuplicate(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
