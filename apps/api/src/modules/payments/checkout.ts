import type { FastifyBaseLogger } from 'fastify';
import type { Payment, PrismaClient } from '../../generated/prisma/client.js';
import type { TenantScope } from '../../plugins/auth.js';
import {
  PaymentRefused,
  PaymentsUnavailable,
  type CheckoutState,
  type Payments,
} from '../../plugins/stripe.js';
import { writeAudit } from '../audit/repository.js';
import { BookingRepository, type BookingRecord } from '../bookings/repository.js';
import { OutboxRepository } from '../email/repository.js';
import {
  bookedOf,
  bookingConfirmed,
  bookingForBusiness,
  paymentTooLate,
  refundFailed,
} from '../email/templates.js';
import { inTurn, LostRace, retryOnLostRace } from '../slots/race.js';
import { SlotRepository } from '../slots/repository.js';
import { PaymentRepository } from './repository.js';

// How long a booking holds its places for its payment.
export const HOLD_MS = 30 * 60_000;
// Stripe refuses a session that runs out sooner than 30 minutes after it is made. The session may
// outlive the hold: the sweep expires it at Stripe before it releases the places.
const SESSION_MS = 31 * 60_000;

export interface CheckoutDeps {
  prisma: PrismaClient;
  payments: Payments;
  // Where the business's dashboard is reached, for the links in mails.
  origin: string;
  log: FastifyBaseLogger;
}

export interface PaymentHold {
  sessionId: string;
  url: string;
  expiresAt: string;
}

// Starts the payment's Checkout Session once; a payment that has one gets it back.
export async function startCheckout(
  { prisma, payments, origin, log }: CheckoutDeps,
  scope: TenantScope,
  slug: string,
  payment: Payment,
  booking: Pick<BookingRecord, 'id' | 'reference' | 'customerEmail'> & {
    slot: { package: { title: string } };
  },
): Promise<PaymentHold> {
  const hold = (sessionId: string, url: string): PaymentHold => ({
    sessionId,
    url,
    expiresAt: payment.expiresAt.toISOString(),
  });
  if (payment.checkoutSessionId !== null && payment.checkoutUrl !== null) {
    return hold(payment.checkoutSessionId, payment.checkoutUrl);
  }
  // Stripe answers a key used again with what it answered first, but only for the same request,
  // and the session's end moves with the clock: within one minute, the same key and request.
  const ends = Math.ceil((Date.now() + SESSION_MS) / 60_000) * 60_000;
  const started = await payments
    .startCheckout({
      accountId: payment.stripeAccountId,
      idempotencyKey: `checkout-${payment.id}-${ends / 1000}`,
      amountCents: payment.amountCents,
      currency: payment.currency,
      feeCents: payment.feeCents,
      title: booking.slot.package.title,
      bookingId: booking.id,
      reference: booking.reference,
      expiresAt: new Date(ends),
      successUrl: `${origin}/t/${slug}/booked?paid={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${origin}/t/${slug}/booked`,
      customerEmail: booking.customerEmail,
    })
    .catch((error: unknown) => {
      // Stripe's words may name the business's account or its setup: the visitor is a stranger.
      if (!(error instanceof PaymentRefused)) throw error;
      log.error({ err: error, payment: payment.id }, 'Stripe refused a checkout');
      throw Object.assign(new Error('This business cannot take payment right now'), {
        statusCode: 409,
      });
    });
  if (started.url === null) throw new PaymentsUnavailable('Stripe gave no checkout address');
  const repository = new PaymentRepository(prisma, scope);
  if (await repository.setSession(payment.id, started.id, started.url)) {
    return hold(started.id, started.url);
  }
  // Another send of the same request stored its session first: that is the one to pay.
  const stored = await repository.find(payment.id);
  if (stored?.checkoutSessionId == null || stored.checkoutUrl === null) {
    throw new PaymentsUnavailable('The checkout was not stored');
  }
  return hold(stored.checkoutSessionId, stored.checkoutUrl);
}

const linkTo = (origin: string, bookingId: string) =>
  `${origin}/dashboard/bookings?booking=${bookingId}`;

async function bookingOf(prisma: PrismaClient, scope: TenantScope, paymentId: string) {
  const payment = await new PaymentRepository(prisma, scope).find(paymentId);
  if (!payment) return null;
  const booking = await new BookingRepository(prisma, scope).find(payment.bookingId);
  return booking && { payment, booking };
}

// Stripe took the money. A booking still held is confirmed; one whose hold ran out is refunded,
// since its places may be sold. Safe to run again for the same payment: it changes nothing twice.
export async function paid(
  deps: CheckoutDeps,
  scope: TenantScope,
  paymentId: string,
  paymentIntentId: string,
): Promise<void> {
  const { prisma, origin } = deps;
  const found = await bookingOf(prisma, scope, paymentId);
  if (!found) return;
  const outcome = await inTurn(found.booking.slotId, () =>
    retryOnLostRace(() =>
      prisma.$transaction(async (tx) => {
        const payments = new PaymentRepository(tx, scope);
        const bookings = new BookingRepository(tx, scope);
        const payment = await payments.find(paymentId);
        const booking = payment && (await bookings.find(payment.bookingId));
        if (!payment || !booking) return 'settled';
        if (payment.status !== 'OPEN' && payment.status !== 'EXPIRED') return 'settled';
        if (booking.status !== 'AWAITING_PAYMENT') return 'late';
        if (!(await payments.move(paymentId, payment.status, 'PAID', { paymentIntentId }))) {
          throw new LostRace();
        }
        if (!(await bookings.moveStatus(booking.id, 'AWAITING_PAYMENT', 'CONFIRMED'))) {
          throw new LostRace();
        }
        const audit = { tenantId: scope.tenantId, actorUserId: null };
        await writeAudit(tx, { ...audit, action: 'payment.paid', entityType: 'Payment', entityId: paymentId });
        await writeAudit(tx, {
          ...audit,
          action: 'booking.status_changed',
          entityType: 'Booking',
          entityId: booking.id,
          metadata: { from: 'AWAITING_PAYMENT', to: 'CONFIRMED' },
        });
        const outbox = new OutboxRepository(tx, scope);
        const business = await outbox.business();
        const booked = bookedOf(booking, booking.slot);
        if (booking.customerEmail !== null) {
          await outbox.add(bookingConfirmed(business, booked, booking.customerEmail));
        }
        const customer = {
          name: booking.customerName ?? '',
          email: booking.customerEmail ?? '',
          phone: booking.customerPhone,
          notes: booking.notes,
        };
        await outbox.add(bookingForBusiness(business, booked, customer, linkTo(origin, booking.id), true));
        return 'confirmed';
      }),
    ),
  );
  if (outcome === 'late') await refundLate(deps, scope, found.payment, paymentIntentId);
}

// The refund is asked for before anything is written, with one key for the payment, so that the
// same news handled twice asks once. Stripe not answering is thrown, so the news comes again.
async function refundLate(
  { prisma, payments, origin, log }: CheckoutDeps,
  scope: TenantScope,
  payment: Payment,
  paymentIntentId: string,
): Promise<void> {
  let refund: { id: string } | null = null;
  let refused: string | null = null;
  try {
    refund = await payments.refund(payment.stripeAccountId, paymentIntentId, `refund-${payment.id}`);
  } catch (error) {
    if (!(error instanceof PaymentRefused)) throw error;
    refused = error.message;
    log.error({ err: error, payment: payment.id }, 'late payment not refunded');
  }
  await prisma.$transaction(async (tx) => {
    const payments = new PaymentRepository(tx, scope);
    const current = await payments.find(payment.id);
    if (!current || (current.status !== 'OPEN' && current.status !== 'EXPIRED')) return;
    const moved =
      refund === null
        ? await payments.move(payment.id, current.status, 'REFUND_FAILED', {
            paymentIntentId,
            refundFailure: refused,
          })
        : await payments.move(payment.id, current.status, 'REFUNDED', {
            paymentIntentId,
            refundId: refund.id,
          });
    if (!moved) return;
    const booking = await new BookingRepository(tx, scope).find(payment.bookingId);
    if (!booking) return;
    await writeAudit(tx, {
      tenantId: scope.tenantId,
      actorUserId: null,
      action: refund === null ? 'payment.refund_failed' : 'payment.late_refunded',
      entityType: 'Payment',
      entityId: payment.id,
    });
    const outbox = new OutboxRepository(tx, scope);
    const business = await outbox.business();
    const booked = bookedOf(booking, booking.slot);
    if (refund === null) {
      const link = linkTo(origin, booking.id);
      await outbox.add(refundFailed(business, booked, refused ?? 'no reason given', link));
    } else if (booking.customerEmail !== null) {
      await outbox.add(paymentTooLate(business, booked, booking.customerEmail));
    }
  });
}

// The hold ran out unpaid: the places go back on sale. No mail; the visitor was told how long the
// places are held. Safe to run again: it changes nothing twice.
export async function released(
  { prisma }: CheckoutDeps,
  scope: TenantScope,
  paymentId: string,
): Promise<void> {
  const found = await bookingOf(prisma, scope, paymentId);
  if (!found) return;
  await inTurn(found.booking.slotId, () =>
    retryOnLostRace(() =>
      prisma.$transaction(async (tx) => {
        const payments = new PaymentRepository(tx, scope);
        const bookings = new BookingRepository(tx, scope);
        const payment = await payments.find(paymentId);
        if (!payment || payment.status !== 'OPEN') return;
        if (!(await payments.move(paymentId, 'OPEN', 'EXPIRED'))) throw new LostRace();
        const audit = { tenantId: scope.tenantId, actorUserId: null };
        await writeAudit(tx, { ...audit, action: 'payment.expired', entityType: 'Payment', entityId: paymentId });
        const booking = await bookings.find(payment.bookingId);
        if (!booking || booking.status !== 'AWAITING_PAYMENT') return;
        if (!(await bookings.moveStatus(booking.id, 'AWAITING_PAYMENT', 'CANCELLED'))) {
          throw new LostRace();
        }
        const slots = new SlotRepository(tx, scope);
        const slot = await slots.find(booking.slotId);
        if (!slot || !(await slots.adjustBooked(slot, -booking.partySize))) throw new LostRace();
        await writeAudit(tx, {
          ...audit,
          action: 'booking.status_changed',
          entityType: 'Booking',
          entityId: booking.id,
          metadata: { from: 'AWAITING_PAYMENT', to: 'CANCELLED' },
        });
      }),
    ),
  );
}

// Acts on what Stripe says of the payment's session now, not on what an event said of it then.
// With `expire`, an open session is closed at Stripe first, so that nobody can pay once the
// places are released.
export async function settle(
  deps: CheckoutDeps,
  scope: TenantScope,
  payment: Payment,
  { expire }: { expire: boolean },
): Promise<void> {
  if (payment.checkoutSessionId === null) {
    if (expire) await released(deps, scope, payment.id);
    return;
  }
  const read = () => deps.payments.readCheckout(payment.stripeAccountId, payment.checkoutSessionId ?? '');
  let state: CheckoutState;
  try {
    state = await read();
  } catch (error) {
    if (!expire || !(error instanceof PaymentRefused)) throw error;
    // Past its hold and Stripe will not say what became of the session (it is unknown there, or
    // the account no longer lets us in): it can no longer be paid, so the places must not wait
    // for ever. A payment that still turns up goes through the late-refund path.
    deps.log.warn({ err: error, payment: payment.id }, 'hold released: Stripe refused to read its session');
    return released(deps, scope, payment.id);
  }
  if (state.status === 'open' && expire) {
    try {
      state = await deps.payments.expireCheckout(payment.stripeAccountId, payment.checkoutSessionId);
    } catch (error) {
      // Paid, or ended otherwise, between reading it and closing it.
      if (!(error instanceof PaymentRefused)) throw error;
      state = await read();
    }
  }
  if (state.status === 'complete' && state.paid && state.paymentIntentId !== null) {
    await paid(deps, scope, payment.id, state.paymentIntentId);
  } else if (state.status === 'expired') {
    await released(deps, scope, payment.id);
  }
}
