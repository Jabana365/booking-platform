import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { TenantScope } from '../../plugins/auth.js';

type Db = PrismaClient | Prisma.TransactionClient;

// A verified Stripe event names a connected account, and that account is what names the business,
// as the slug does on the storefront. Reads nothing but what finding it needs.
export function findBusinessByAccount(db: Db, stripeAccountId: string) {
  return db.tenant.findUnique({
    where: { stripeAccountId },
    select: { id: true, slug: true },
  });
}

// A business's link to Stripe. The tenant comes only from the scope given at construction.
export class ConnectionRepository {
  constructor(
    private readonly db: Db,
    private readonly scope: TenantScope,
  ) {}

  find() {
    return this.db.tenant.findUniqueOrThrow({
      where: { id: this.scope.tenantId },
      select: { slug: true, contactEmail: true, stripeAccountId: true, chargesEnabled: true },
    });
  }

  // True only if this call stored it: an account, once stored, is never replaced.
  async setAccount(stripeAccountId: string): Promise<boolean> {
    const { count } = await this.db.tenant.updateMany({
      where: { id: this.scope.tenantId, stripeAccountId: null },
      data: { stripeAccountId },
    });
    return count === 1;
  }

  // True only if this call changed it.
  async setCharges(chargesEnabled: boolean): Promise<boolean> {
    const { count } = await this.db.tenant.updateMany({
      where: { id: this.scope.tenantId, chargesEnabled: !chargesEnabled },
      data: { chargesEnabled },
    });
    return count === 1;
  }
}
