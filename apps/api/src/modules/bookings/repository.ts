import type { $Enums, Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { TenantScope } from '../../plugins/auth.js';

export type NewBooking = Pick<
  Prisma.BookingUncheckedCreateInput,
  | 'slotId'
  | 'reference'
  | 'partySize'
  | 'totalCents'
  | 'currency'
  | 'customerName'
  | 'customerEmail'
  | 'customerPhone'
  | 'notes'
>;

const include = {
  slot: {
    select: { id: true, startsAt: true, packageId: true, package: { select: { title: true } } },
  },
} satisfies Prisma.BookingInclude;

export type BookingRecord = Prisma.BookingGetPayload<{ include: typeof include }>;

// Where a row stands in the list, which runs newest first by (createdAt, id).
export interface ListPosition {
  id: string;
  createdAt: Date;
}

export class BookingRepository {
  constructor(
    private readonly db: PrismaClient | Prisma.TransactionClient,
    private readonly scope: TenantScope,
  ) {}

  private own(id: string) {
    return { id, tenantId: this.scope.tenantId };
  }

  find(id: string) {
    return this.db.booking.findUnique({ where: this.own(id), include });
  }

  findPosition(id: string) {
    const select = { id: true, createdAt: true } satisfies Prisma.BookingSelect;
    return this.db.booking.findUnique({ where: this.own(id), select });
  }

  list({
    status,
    after,
    take,
  }: {
    status?: $Enums.BookingStatus;
    after?: ListPosition;
    take: number;
  }) {
    return this.db.booking.findMany({
      where: {
        tenantId: this.scope.tenantId,
        status,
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

  // The parties of these departures, in the order they asked. A cancelled one is not coming.
  listForSlots(slotIds: string[]) {
    return this.db.booking.findMany({
      where: {
        tenantId: this.scope.tenantId,
        slotId: { in: slotIds },
        status: { not: 'CANCELLED' },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include,
    });
  }

  // True only for the caller whose write took the booking out of the status it was read in.
  async moveStatus(id: string, from: $Enums.BookingStatus, to: $Enums.BookingStatus) {
    const { count } = await this.db.booking.updateMany({
      where: { ...this.own(id), status: from },
      data: { status: to },
    });
    return count === 1;
  }

  // Fields are picked one by one, so that nothing handed in can set the tenant or the status.
  create(data: NewBooking) {
    const { slotId, reference, partySize, totalCents, currency } = data;
    const { customerName, customerEmail, customerPhone, notes } = data;
    return this.db.booking.create({
      data: {
        tenantId: this.scope.tenantId,
        slotId,
        reference,
        partySize,
        totalCents,
        currency,
        customerName,
        customerEmail,
        customerPhone,
        notes,
      },
    });
  }
}
