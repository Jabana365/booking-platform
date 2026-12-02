import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { TenantScope } from '../../plugins/auth.js';

export type PackageData = Pick<
  Prisma.PackageUncheckedCreateInput,
  'slug' | 'title' | 'description' | 'priceCents' | 'durationMinutes' | 'isPublished'
>;

export type PackageChanges = Partial<Omit<PackageData, 'slug'>>;

// As in StaffRepository, the tenant comes only from the scope given at construction.
export class PackageRepository {
  constructor(
    private readonly db: PrismaClient | Prisma.TransactionClient,
    private readonly scope: TenantScope,
  ) {}

  private own(id: string) {
    return { id, tenantId: this.scope.tenantId };
  }

  list() {
    return this.db.package.findMany({
      where: { tenantId: this.scope.tenantId },
      orderBy: { createdAt: 'asc' },
    });
  }

  find(id: string) {
    return this.db.package.findUnique({ where: this.own(id) });
  }

  listPublished(limit = 100) {
    return this.db.package.findMany({
      where: { tenantId: this.scope.tenantId, isPublished: true },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
  }

  findPublished(slug: string) {
    const { tenantId } = this.scope;
    return this.db.package.findUnique({
      where: { tenantId_slug: { tenantId, slug }, isPublished: true },
    });
  }

  // Fields are picked one by one, so that nothing handed in can set the tenant.
  create({ slug, title, description, priceCents, durationMinutes, isPublished }: PackageData) {
    const { tenantId } = this.scope;
    return this.db.package.create({
      data: { tenantId, slug, title, description, priceCents, durationMinutes, isPublished },
    });
  }

  update(
    id: string,
    { title, description, priceCents, durationMinutes, isPublished }: PackageChanges,
  ) {
    return this.db.package.update({
      where: this.own(id),
      data: { title, description, priceCents, durationMinutes, isPublished },
    });
  }
}
