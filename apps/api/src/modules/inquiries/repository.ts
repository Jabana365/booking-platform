import type { $Enums, Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { TenantScope } from '../../plugins/auth.js';
import type { ListPosition } from '../bookings/repository.js';

const include = { package: { select: { title: true } } } satisfies Prisma.InquiryInclude;

export type InquiryRecord = Prisma.InquiryGetPayload<{ include: typeof include }>;

export type NewInquiry = Pick<
  Prisma.InquiryUncheckedCreateInput,
  'packageId' | 'name' | 'email' | 'phone' | 'message' | 'idempotencyKey'
>;

export class InquiryRepository {
  constructor(
    private readonly db: PrismaClient | Prisma.TransactionClient,
    private readonly scope: TenantScope,
  ) {}

  private own(id: string) {
    return { id, tenantId: this.scope.tenantId };
  }

  // Fields are picked one by one, so that nothing handed in can set the tenant or the status.
  create({ packageId, name, email, phone, message, idempotencyKey }: NewInquiry) {
    const { tenantId } = this.scope;
    return this.db.inquiry.create({
      data: { tenantId, packageId, name, email, phone, message, idempotencyKey },
    });
  }

  // The question a request with this key has already left.
  findByKey(idempotencyKey: string) {
    const tenantId_idempotencyKey = { tenantId: this.scope.tenantId, idempotencyKey };
    return this.db.inquiry.findUnique({
      where: { tenantId_idempotencyKey },
      include: { package: { select: { slug: true } } },
    });
  }

  // How many questions the business has been asked since then, counted no further than `most`.
  countSince(since: Date, most: number) {
    const { tenantId } = this.scope;
    return this.db.inquiry.count({ where: { tenantId, createdAt: { gt: since } }, take: most });
  }

  find(id: string) {
    return this.db.inquiry.findUnique({ where: this.own(id), include });
  }

  findPosition(id: string) {
    const select = { id: true, createdAt: true } satisfies Prisma.InquirySelect;
    return this.db.inquiry.findUnique({ where: this.own(id), select });
  }

  list({
    status,
    asked,
    packageId,
    after,
    take,
  }: {
    status?: $Enums.InquiryStatus;
    // The instants the question was asked in: `gte` included, `lt` not.
    asked?: { gte?: Date; lt?: Date };
    packageId?: string;
    after?: ListPosition;
    take: number;
  }) {
    return this.db.inquiry.findMany({
      where: {
        tenantId: this.scope.tenantId,
        status,
        ...(asked && { createdAt: asked }),
        ...(packageId && { packageId }),
        ...(after && {
          OR: [
            { createdAt: { lt: after.createdAt } },
            { createdAt: after.createdAt, id: { lt: after.id } },
          ],
        }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      include,
    });
  }

  async moveStatus(id: string, from: $Enums.InquiryStatus, to: $Enums.InquiryStatus) {
    const { count } = await this.db.inquiry.updateMany({
      where: { ...this.own(id), status: from },
      data: { status: to },
    });
    return count === 1;
  }
}
