import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { TenantContext } from '../../plugins/auth.js';

const omit = { passwordHash: true } satisfies Prisma.UserOmit;

// All of the business record that its owner may change.
export interface TenantProfile {
  name?: string;
  contactEmail?: string;
  brandColor?: string | null;
}

// The tenant comes only from the context given at construction. No method takes one as an argument,
// so a caller cannot ask about another tenant.
export class StaffRepository {
  constructor(
    private readonly db: PrismaClient | Prisma.TransactionClient,
    private readonly context: TenantContext,
  ) {}

  // Owners are accounts of the tenant too, but nothing here may change them.
  private staffMember(id: string) {
    return { id, tenantId: this.context.tenantId, role: 'TENANT_STAFF' as const };
  }

  findTenant() {
    return this.db.tenant.findUniqueOrThrow({ where: { id: this.context.tenantId } });
  }

  updateTenant({ name, contactEmail, brandColor }: TenantProfile) {
    return this.db.tenant.update({
      where: { id: this.context.tenantId },
      data: { name, contactEmail, brandColor },
    });
  }

  list() {
    return this.db.user.findMany({
      where: { tenantId: this.context.tenantId },
      orderBy: { createdAt: 'asc' },
      omit,
    });
  }

  findStaff(id: string) {
    return this.db.user.findUnique({ where: this.staffMember(id), omit });
  }

  // Fields are picked one by one, so that nothing handed in can set the tenant or the role.
  create({ email, name, passwordHash }: { email: string; name: string; passwordHash: string }) {
    const { tenantId } = this.context;
    return this.db.user.create({
      data: { email, name, passwordHash, tenantId, role: 'TENANT_STAFF' },
      omit,
    });
  }

  // True only if this call changed the account. Needs a transaction. The user row is written first:
  // that waits for a login that holds it, and only then is that login's session there to revoke.
  async setDisabled(id: string, disabled: boolean): Promise<boolean> {
    const { count } = await this.db.user.updateMany({
      where: { ...this.staffMember(id), disabledAt: disabled ? null : { not: null } },
      data: { disabledAt: disabled ? new Date() : null },
    });
    if (count === 0) return false;
    if (disabled) {
      const { tenantId, role } = this.staffMember(id);
      await this.db.refreshToken.updateMany({
        where: { userId: id, user: { tenantId, role }, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    return true;
  }
}
