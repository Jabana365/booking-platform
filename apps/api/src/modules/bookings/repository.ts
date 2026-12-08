import type { BookingPaymentFilter } from '@booking/shared';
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
  | 'idempotencyKey'
>;

const include = {
  slot: {
    select: { id: true, startsAt: true, packageId: true, package: { select: { title: true } } },
  },
  // What the business may see of the payment: never Stripe's ids.
  payment: { select: { status: true, amountCents: true, currency: true, refundFailure: true } },
} satisfies Prisma.BookingInclude;

export type BookingRecord = Prisma.BookingGetPayload<{ include: typeof include }>;

// Where a row stands in the list, which runs newest first by (createdAt, id).
export interface ListPosition {
  id: string;
  createdAt: Date;
}

// Prisma hands the text to LIKE as it is, where these three would not be taken literally.
const literally = (text: string) => text.replace(/[\\%_]/g, '\\$&');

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

  // The booking a request with this key has already made.
  findByKey(idempotencyKey: string) {
    const tenantId_idempotencyKey = { tenantId: this.scope.tenantId, idempotencyKey };
    return this.db.booking.findUnique({ where: { tenantId_idempotencyKey }, include });
  }

  findPosition(id: string) {
    const select = { id: true, createdAt: true } satisfies Prisma.BookingSelect;
    return this.db.booking.findUnique({ where: this.own(id), select });
  }

  // Bookings whose slot had started by then.
  private startedBy(when: Date) {
    return { slot: { startsAt: { lte: when } } } satisfies Prisma.BookingWhereInput;
  }

  // References are stored in capitals and emails in small letters; names are as the customer typed.
  private matching(text: string): Prisma.BookingWhereInput[] {
    const wanted = literally(text);
    return [
      { reference: { startsWith: wanted.toUpperCase() } },
      { customerName: { contains: wanted, mode: 'insensitive' } },
      { customerEmail: { contains: wanted.toLowerCase() } },
    ];
  }

  count(status: $Enums.BookingStatus, startedBy?: Date) {
    return this.db.booking.count({
      where: { tenantId: this.scope.tenantId, status, ...(startedBy && this.startedBy(startedBy)) },
    });
  }

  list({
    status,
    startedBy,
    departing,
    packageId,
    payment,
    text,
    after,
    take,
  }: {
    status?: $Enums.BookingStatus;
    startedBy?: Date;
    // The instants the departure falls in: `gte` included, `lt` not.
    departing?: { gte?: Date; lt?: Date };
    packageId?: string;
    payment?: BookingPaymentFilter;
    text?: string;
    after?: ListPosition;
    take: number;
  }) {
    // All of them must hold. A slot condition each, since they would overwrite one another as keys.
    const conditions: Prisma.BookingWhereInput[] = [
      ...(startedBy ? [this.startedBy(startedBy)] : []),
      ...(departing ? [{ slot: { startsAt: departing } }] : []),
      ...(packageId ? [{ slot: { packageId } }] : []),
      ...(payment ? [payment === 'NONE' ? { payment: null } : { payment: { status: payment } }] : []),
      ...(text !== undefined ? [{ OR: this.matching(text) }] : []),
    ];
    return this.db.booking.findMany({
      where: {
        tenantId: this.scope.tenantId,
        status,
        ...(conditions.length > 0 && { AND: conditions }),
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

  // Fields are picked one by one, so that nothing handed in can set the tenant. A booking starts as
  // a request, or waiting for its payment.
  create(data: NewBooking, status: 'PENDING' | 'AWAITING_PAYMENT' = 'PENDING') {
    const { slotId, reference, partySize, totalCents, currency } = data;
    const { customerName, customerEmail, customerPhone, notes, idempotencyKey } = data;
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
        idempotencyKey,
        status,
      },
    });
  }
}
