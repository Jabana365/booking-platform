import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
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

export class BookingRepository {
  constructor(
    private readonly db: PrismaClient | Prisma.TransactionClient,
    private readonly scope: TenantScope,
  ) {}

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
