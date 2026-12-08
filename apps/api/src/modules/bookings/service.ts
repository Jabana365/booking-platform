import type {
  BookingConfirmationDto,
  BookingCountsDto,
  BookingDto,
  BookingStatus,
  createBookingSchema,
  listBookingsQuerySchema,
  searchBookingsSchema,
  updateBookingStatusSchema,
} from '@booking/shared';
import type { z } from 'zod';
import type { Payment, PrismaClient } from '../../generated/prisma/client.js';
import type { TenantContext, TenantScope } from '../../plugins/auth.js';
import { NotSetUp } from '../../plugins/errors.js';
import { writeAudit } from '../audit/repository.js';
import { HOLD_MS, startCheckout, type CheckoutDeps } from '../payments/checkout.js';
import { cancelWithPayment, retryRefund } from '../payments/refunds.js';
import { ConnectionRepository, PaymentRepository } from '../payments/repository.js';
import { OutboxRepository } from '../email/repository.js';
import {
  bookedOf,
  bookingCancelled,
  bookingConfirmed,
  bookingForBusiness,
  bookingReceived,
} from '../email/templates.js';
import { inTurn, LostRace, retryOnLostRace } from '../slots/race.js';
import { SlotRepository } from '../slots/repository.js';
import { slotNotFound } from '../slots/service.js';
import { dayRange } from '../slots/zone.js';
import { StaffRepository } from '../staff/repository.js';
import { isDuplicate } from '../tenants/repository.js';
import { newReference } from './reference.js';
import { BookingRepository, type BookingRecord } from './repository.js';

// CANCELLED and COMPLETED are final. Only its payment confirms a booking awaiting payment.
const MOVES: Record<BookingStatus, readonly BookingStatus[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  AWAITING_PAYMENT: ['CANCELLED'],
  CONFIRMED: ['CANCELLED', 'COMPLETED'],
  CANCELLED: [],
  COMPLETED: [],
};

const failure = (statusCode: number, message: string) =>
  Object.assign(new Error(message), { statusCode });
const noPlaces = () => failure(409, 'Not enough places left');
const bookingNotFound = () => failure(404, 'Booking not found');
export const sentOtherwise = () =>
  failure(422, 'This request was already sent with different details');

export function toBookingDto({ slot, payment, ...booking }: BookingRecord): BookingDto {
  return {
    id: booking.id,
    reference: booking.reference,
    status: booking.status,
    partySize: booking.partySize,
    totalCents: booking.totalCents,
    currency: booking.currency,
    customerName: booking.customerName,
    customerEmail: booking.customerEmail,
    customerPhone: booking.customerPhone,
    notes: booking.notes,
    createdAt: booking.createdAt.toISOString(),
    slot: {
      id: slot.id,
      startsAt: slot.startsAt.toISOString(),
      packageId: slot.packageId,
      packageTitle: slot.package.title,
    },
    payment,
  };
}

// What the visitor is told about a booking, now and whenever the same request is sent again.
function toConfirmation(
  booking: Pick<BookingRecord, 'reference' | 'status' | 'partySize' | 'totalCents' | 'currency'>,
  slot: { startsAt: Date; package: { title: string } },
): BookingConfirmationDto {
  const { reference, status, partySize, totalCents, currency } = booking;
  const startsAt = slot.startsAt.toISOString();
  return {
    reference,
    status,
    packageTitle: slot.package.title,
    startsAt,
    partySize,
    totalCents,
    currency,
    payment: null,
  };
}

// What a visitor typed or chose, compared with what is stored. A field left out is stored as null.
function sameRequest(
  stored: BookingRecord,
  sent: z.infer<typeof createBookingSchema>,
): boolean {
  return (
    stored.slotId === sent.slotId &&
    stored.partySize === sent.partySize &&
    stored.customerName === sent.customerName &&
    stored.customerEmail === sent.customerEmail &&
    stored.customerPhone === (sent.customerPhone ?? null) &&
    stored.notes === (sent.notes ?? null)
  );
}

// Stripe refuses a charge below this, in the smallest unit of the usual currencies; a smaller
// total is requested and confirmed by hand, as at a business without Stripe.
const MIN_CHARGE_CENTS = 50;

// Where a business takes payment: the payments and the platform's fee, in hundredths of a percent.
export interface TakesPayment {
  deps: CheckoutDeps;
  feeBps: number;
  slug: string;
}

// What the visitor is told about, and what their payment needs.
type Made = Pick<
  BookingRecord,
  'id' | 'reference' | 'status' | 'partySize' | 'totalCents' | 'currency' | 'customerEmail'
> & { slot: { startsAt: Date; package: { title: string } } };

// What a visitor does: no user is behind it, and the price is whatever the package costs now.
// With a key, the same request sent again is answered like the first and writes nothing. Where the
// business takes payment, the booking holds its places while the visitor pays at Stripe.
export async function createBooking(
  prisma: PrismaClient,
  scope: TenantScope,
  // The business's currency, and the origin its dashboard is reached at.
  { currency, origin }: { currency: string; origin: string },
  input: z.infer<typeof createBookingSchema>,
  key?: string,
  pay: TakesPayment | null = null,
): Promise<BookingConfirmationDto> {
  const { slotId, partySize, ...customer } = input;
  const attempt = () =>
    prisma.$transaction(async (tx): Promise<{ booking: Made; payment: Payment | null }> => {
      const slots = new SlotRepository(tx, scope);
      const bookings = new BookingRepository(tx, scope);
      const slot = await slots.findBookable(slotId, new Date());
      // Looked up after the slot: a first send that filled it is then seen here as well. And
      // before the slot is judged, which may have filled or passed since that first send.
      const first = key === undefined ? null : await bookings.findByKey(key);
      if (first) {
        if (!sameRequest(first, input)) throw sentOtherwise();
        const payment = await new PaymentRepository(tx, scope).findByBooking(first.id);
        return { booking: first, payment };
      }
      if (!slot) throw slotNotFound();
      if (slot.capacity - slot.booked < partySize) throw noPlaces();
      if (!(await slots.adjustBooked(slot, partySize))) throw new LostRace();
      const totalCents = slot.package.priceCents * partySize;
      const account =
        pay === null || totalCents < MIN_CHARGE_CENTS
          ? null
          : (await new ConnectionRepository(tx, scope).find()).stripeAccountId;
      const made = await bookings.create(
        {
          ...customer,
          slotId,
          partySize,
          reference: newReference(),
          totalCents,
          currency,
          idempotencyKey: key,
        },
        account === null ? 'PENDING' : 'AWAITING_PAYMENT',
      );
      const booking = { ...made, slot };
      await writeAudit(tx, {
        tenantId: scope.tenantId,
        actorUserId: null,
        action: 'booking.created',
        entityType: 'Booking',
        entityId: booking.id,
        metadata: { slotId, partySize },
      });
      if (pay !== null && account !== null) {
        // Rounded down: the business is never charged more than the rate.
        const feeCents = Math.floor((totalCents * pay.feeBps) / 10_000);
        const payment = await new PaymentRepository(tx, scope).create({
          bookingId: booking.id,
          stripeAccountId: account,
          amountCents: totalCents,
          currency,
          feeCents,
          expiresAt: new Date(Date.now() + HOLD_MS),
        });
        // No mail yet: the booking is news only once it is paid.
        return { booking, payment };
      }
      // Written here, so that there is mail for every booking and for no other.
      const outbox = new OutboxRepository(tx, scope);
      const business = await outbox.business();
      const booked = bookedOf(booking, slot);
      await outbox.add(bookingReceived(business, booked, customer.customerEmail));
      const asked = {
        name: customer.customerName,
        email: customer.customerEmail,
        phone: customer.customerPhone ?? null,
        notes: customer.notes ?? null,
      };
      const link = `${origin}/dashboard/bookings?booking=${booking.id}`;
      await outbox.add(bookingForBusiness(business, booked, asked, link));
      return { booking, payment: null };
    });

  const { booking, payment } = await inTurn(slotId, () =>
    retryOnLostRace(() =>
      attempt().catch((error: unknown) => {
        // Either its random reference is taken, and another is drawn, or its key is: then the
        // first send has been written meanwhile and the next attempt finds it.
        throw isDuplicate(error) ? new LostRace() : error;
      }),
    ),
  );
  const confirmation = toConfirmation(booking, booking.slot);
  // Only while its places are held is there anything to pay. Stripe is asked outside the
  // transaction; if it does not answer, the places stay held and the same request tries again.
  if (pay === null || payment === null || payment.status !== 'OPEN') return confirmation;
  return {
    ...confirmation,
    payment: await startCheckout(pay.deps, scope, pay.slug, payment, booking),
  };
}

// What a member of the business does with its bookings. A booking with a payment needs Stripe to
// be cancelled, or to try a failed refund again.
export function createBookingService(
  prisma: PrismaClient,
  context: TenantContext,
  pay: CheckoutDeps | null = null,
) {
  const repository = new BookingRepository(prisma, context);
  const payments = () => {
    if (pay === null) throw new NotSetUp('Payments are not set up');
    return pay;
  };
  async function get(id: string): Promise<BookingDto> {
    const found = await repository.find(id);
    if (!found) throw bookingNotFound();
    return toBookingDto(found);
  }

  // One page of the list, newest first, narrowed by whatever is asked for.
  async function page(
    filter: Omit<Parameters<BookingRepository['list']>[0], 'after' | 'take'>,
    cursor: string | undefined,
    limit: number,
  ) {
    // Looked up within the tenant, so that another tenant's id says nothing about its rows.
    const after = cursor === undefined ? undefined : await repository.findPosition(cursor);
    if (after === null) throw failure(400, 'Unknown cursor');
    // One row more than asked for shows whether there is a next page.
    const rows = await repository.list({ ...filter, after, take: limit + 1 });
    const bookings = rows.slice(0, limit).map(toBookingDto);
    return { bookings, nextCursor: rows.length > limit ? (bookings.at(-1)?.id ?? null) : null };
  }

  return {
    // What waits for the business: requests to answer, and tours that are over to tick off.
    async counts(): Promise<BookingCountsDto> {
      const [pending, toComplete] = await Promise.all([
        repository.count('PENDING'),
        repository.count('CONFIRMED', new Date()),
      ]);
      return { pending, toComplete };
    },

    async list({
      status,
      started,
      from,
      to,
      packageId,
      payment,
      cursor,
      limit,
    }: z.infer<typeof listBookingsQuerySchema>) {
      const startedBy = started === undefined ? undefined : new Date();
      // Days are the business's own, so its time zone is read only when a day is asked for.
      const departing =
        from === undefined && to === undefined
          ? undefined
          : dayRange({ from, to }, (await new StaffRepository(prisma, context).findTenant()).timezone);
      return page({ status, startedBy, departing, packageId, payment }, cursor, limit);
    },

    search({ q, cursor, limit }: z.infer<typeof searchBookingsSchema>) {
      return page({ text: q }, cursor, limit);
    },

    get,

    async retryRefund(id: string): Promise<BookingDto> {
      await retryRefund(payments(), context, id);
      return get(id);
    },

    async setStatus(
      id: string,
      to: z.infer<typeof updateBookingStatusSchema>['status'],
    ): Promise<BookingDto> {
      const change = () =>
        retryOnLostRace(() =>
          prisma.$transaction(async (tx) => {
            const bookings = new BookingRepository(tx, context);
            const booking = await bookings.find(id);
            if (!booking) throw bookingNotFound();
            const from = booking.status;
            if (from === to) return toBookingDto(booking);
            if (!MOVES[from].includes(to)) {
              throw failure(409, `Booking cannot move from ${from} to ${to}`);
            }
            if (to === 'COMPLETED' && booking.slot.startsAt > new Date()) {
              throw failure(409, 'This slot has not started yet');
            }
            if (!(await bookings.moveStatus(id, from, to))) throw new LostRace();
            if (to === 'CANCELLED') {
              const slots = new SlotRepository(tx, context);
              const slot = await slots.find(booking.slotId);
              if (!slot || !(await slots.adjustBooked(slot, -booking.partySize))) {
                throw new LostRace();
              }
            }
            await writeAudit(tx, {
              tenantId: context.tenantId,
              actorUserId: context.userId,
              action: 'booking.status_changed',
              entityType: 'Booking',
              entityId: id,
              metadata: { from, to },
            });
            // The customer hears the outcome, unless they have been erased since they asked.
            if (to !== 'COMPLETED' && booking.customerEmail !== null) {
              const outbox = new OutboxRepository(tx, context);
              const write = to === 'CONFIRMED' ? bookingConfirmed : bookingCancelled;
              const booked = bookedOf(booking, booking.slot);
              await outbox.add(write(await outbox.business(), booked, booking.customerEmail));
            }
            return toBookingDto({ ...booking, status: to });
          }),
        );
      if (to !== 'CANCELLED') return change();
      // Cancelling writes to the slot, so it queues with the slot's other writers.
      const target = await repository.find(id);
      if (!target) throw bookingNotFound();
      // Money held or taken goes back first, or the session is closed: Stripe is asked outside
      // any transaction, and while it waits nothing about the booking changes.
      const settled = target.status === 'AWAITING_PAYMENT' || target.payment?.status === 'PAID';
      if (target.payment !== null && settled) {
        if (await cancelWithPayment(payments(), context, id)) return get(id);
      }
      return inTurn(target.slotId, change);
    },
  };
}
