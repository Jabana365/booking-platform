import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { TenantScope } from '../../plugins/auth.js';

// An upload left unconfirmed this long no longer counts, and the sweep removes it.
export const UPLOAD_LIFETIME_MS = 60 * 60_000;

export interface NewPhoto {
  packageId: string;
  key: string;
  contentType: string;
  bytes: number;
  description: string;
}

// As in PackageRepository, the tenant comes only from the scope given at construction.
export class PhotoRepository {
  constructor(
    private readonly db: PrismaClient | Prisma.TransactionClient,
    private readonly scope: TenantScope,
  ) {}

  // Writers of one tour's photos take turns on the tour's row, so the limit and the order hold.
  async takeTurn(packageId: string): Promise<boolean> {
    const { count } = await this.db.package.updateMany({
      where: { id: packageId, tenantId: this.scope.tenantId },
      data: { updatedAt: new Date() },
    });
    return count === 1;
  }

  countHeld(packageId: string, now: Date) {
    return this.db.tourPhoto.count({
      where: {
        tenantId: this.scope.tenantId,
        packageId,
        discardedAt: null,
        OR: [
          { confirmedAt: { not: null } },
          { createdAt: { gt: new Date(now.getTime() - UPLOAD_LIFETIME_MS) } },
        ],
      },
    });
  }

  create({ packageId, key, contentType, bytes, description }: NewPhoto) {
    const { tenantId } = this.scope;
    return this.db.tourPhoto.create({
      data: { tenantId, packageId, key, contentType, bytes, description, position: 0 },
    });
  }

  find(packageId: string, id: string) {
    return this.db.tourPhoto.findFirst({
      where: { id, packageId, tenantId: this.scope.tenantId, discardedAt: null },
    });
  }

  listShown(packageIds: string[]) {
    return this.db.tourPhoto.findMany({
      where: { tenantId: this.scope.tenantId, packageId: { in: packageIds }, confirmedAt: { not: null } },
      orderBy: [{ packageId: 'asc' }, { position: 'asc' }],
    });
  }

  confirm(id: string, position: number) {
    return this.db.tourPhoto.update({
      where: { id, tenantId: this.scope.tenantId },
      data: { confirmedAt: new Date(), position },
    });
  }

  describe(id: string, description: string) {
    return this.db.tourPhoto.update({
      where: { id, tenantId: this.scope.tenantId },
      data: { description },
    });
  }

  place(id: string, position: number) {
    return this.db.tourPhoto.update({
      where: { id, tenantId: this.scope.tenantId },
      data: { position },
    });
  }

  // Only while unconfirmed: a photo shown on the storefront goes through remove.
  discard(id: string) {
    return this.db.tourPhoto.updateMany({
      where: { id, tenantId: this.scope.tenantId, confirmedAt: null },
      data: { discardedAt: new Date() },
    });
  }

  // Hidden, not deleted: the sweep deletes the row once its upload link can no longer be used.
  remove(id: string) {
    return this.db.tourPhoto.update({
      where: { id, tenantId: this.scope.tenantId },
      data: { confirmedAt: null, discardedAt: new Date() },
    });
  }

  closeUp(packageId: string, after: number) {
    return this.db.tourPhoto.updateMany({
      where: {
        tenantId: this.scope.tenantId,
        packageId,
        confirmedAt: { not: null },
        position: { gt: after },
      },
      data: { position: { decrement: 1 } },
    });
  }
}
