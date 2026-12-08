import type { Payment } from '../../generated/prisma/client.js';
import type { TenantContext, TenantScope } from '../../plugins/auth.js';
import { PaymentRefused, PaymentsUnavailable, type CheckoutState } from '../../plugins/stripe.js';
import { writeAudit } from '../audit/repository.js';
import { BookingRepository } from '../bookings/repository.js';
import { OutboxRepository } from '../email/repository.js';
import { bookedOf, bookingCancelled, bookingRefunded, refundFailed } from '../email/templates.js';
import { inTurn, LostRace, retryOnLostRace } from '../slots/race.js';
import { SlotRepository } from '../slots/repository.js';
import { paid, type CheckoutDeps } from './checkout.js';
import { PaymentRepository } from './repository.js';

const failure = (statusCode: number, message: string) =>
  Object.assign(new Error(message), { statusCode });

const linkTo = (origin: string, bookingId: string) =>
  `${origin}/dashboard/bookings?booking=${bookingId}`;

// Closes the session at Stripe, so that nobody pays once the places are released. Stripe refuses
// to close one that has ended meanwhile; what it says of it then is what counts.
async function closeSession({ payments }: CheckoutDeps, payment: Payment): Promise<CheckoutState> {
  const sessionId = payment.checkoutSessionId ?? '';
  try {
    return await payments.expireCheckout(payment.stripeAccountId, sessionId);
  } catch (error) {
    if (!(error instanceof PaymentRefused)) throw error;
    return payments.readCheckout(payment.stripeAccountId, sessionId);
  }
}

// A member cancels a booking that has a payment. Stripe is asked first, and nothing here changes
// if it says no or does not answer. False when there is nothing about the payment to do.
export async function cancelWithPayment(
  deps: CheckoutDeps,
  context: TenantContext,
  bookingId: string,
): Promise<boolean> {
  const { prisma } = deps;
  const read = async () => {
    const payment = await new PaymentRepository(prisma, context).findByBooking(bookingId);
    const booking = await new BookingRepository(prisma, context).find(bookingId);
    return payment && booking && { payment, booking };
  };
  let found = await read();
  if (!found) return false;
  if (found.booking.status === 'AWAITING_PAYMENT' && found.payment.status === 'OPEN') {
    if (found.payment.checkoutSessionId !== null) {
      const state = await closeSession(deps, found.payment);
      // Paid at that moment: confirmed as paid, then refunded and cancelled below.
      if (state.status === 'complete' && state.paid && state.paymentIntentId !== null) {
        await paid(deps, context, found.payment.id, state.paymentIntentId);
      } else if (state.status === 'open') {
        throw new PaymentsUnavailable('The checkout could not be closed');
      }
    }
    found = await read();
    if (!found) return false;
    if (found.booking.status === 'AWAITING_PAYMENT') {
      await cancelHeld(deps, context, found.payment.id);
      return true;
    }
  }
  if (found.booking.status === 'CONFIRMED' && found.payment.status === 'PAID') {
    await refundAndCancel(deps, context, found.payment);
    return true;
  }
  return false;
}

// The places go back on sale and the session can no longer be paid.
async function cancelHeld({ prisma }: CheckoutDeps, context: TenantContext, paymentId: string) {
  const payment = await new PaymentRepository(prisma, context).find(paymentId);
  const target = payment && (await new BookingRepository(prisma, context).find(payment.bookingId));
  if (!target) return;
  await inTurn(target.slotId, () =>
    retryOnLostRace(() =>
      prisma.$transaction(async (tx) => {
        const payments = new PaymentRepository(tx, context);
        const bookings = new BookingRepository(tx, context);
        const current = await payments.find(paymentId);
        const booking = current && (await bookings.find(current.bookingId));
        if (!current || !booking || current.status !== 'OPEN') return;
        if (booking.status !== 'AWAITING_PAYMENT') return;
        if (!(await payments.move(paymentId, 'OPEN', 'EXPIRED'))) throw new LostRace();
        if (!(await bookings.moveStatus(booking.id, 'AWAITING_PAYMENT', 'CANCELLED'))) {
          throw new LostRace();
        }
        const slots = new SlotRepository(tx, context);
        const slot = await slots.find(booking.slotId);
        if (!slot || !(await slots.adjustBooked(slot, -booking.partySize))) throw new LostRace();
        const audit = { tenantId: context.tenantId, actorUserId: context.userId };
        await writeAudit(tx, {
          ...audit,
          action: 'payment.expired',
          entityType: 'Payment',
          entityId: paymentId,
        });
        await writeAudit(tx, {
          ...audit,
          action: 'booking.status_changed',
          entityType: 'Booking',
          entityId: booking.id,
          metadata: { from: 'AWAITING_PAYMENT', to: 'CANCELLED' },
        });
        if (booking.customerEmail !== null) {
          const outbox = new OutboxRepository(tx, context);
          const booked = bookedOf(booking, booking.slot);
          await outbox.add(bookingCancelled(await outbox.business(), booked, booking.customerEmail));
        }
      }),
    ),
  );
}

// The money goes back first. Stripe answers a key used again with its first answer, so a refusal
// is counted and the next try after it asks with a new key.
async function refundAndCancel(deps: CheckoutDeps, context: TenantContext, payment: Payment) {
  const { prisma, payments } = deps;
  const repository = new PaymentRepository(prisma, context);
  const refused = await repository.countAudited(payment.id, 'payment.refund_refused');
  const key = refused === 0 ? `refund-${payment.id}` : `refund-${payment.id}-cancel-${refused}`;
  let refund: { id: string };
  try {
    refund = await payments.refund(payment.stripeAccountId, payment.paymentIntentId ?? '', key);
  } catch (error) {
    if (error instanceof PaymentRefused) {
      await prisma.$transaction((tx) =>
        writeAudit(tx, {
          tenantId: context.tenantId,
          actorUserId: context.userId,
          action: 'payment.refund_refused',
          entityType: 'Payment',
          entityId: payment.id,
          metadata: { reason: error.message },
        }),
      );
    }
    throw error;
  }
  const target = await new BookingRepository(prisma, context).find(payment.bookingId);
  if (!target) return;
  await inTurn(target.slotId, () =>
    retryOnLostRace(() =>
      prisma.$transaction(async (tx) => {
        const payments = new PaymentRepository(tx, context);
        const bookings = new BookingRepository(tx, context);
        const current = await payments.find(payment.id);
        const booking = current && (await bookings.find(current.bookingId));
        if (!current || !booking || current.status !== 'PAID') return;
        if (!(await payments.move(payment.id, 'PAID', 'REFUNDED', { refundId: refund.id }))) {
          throw new LostRace();
        }
        const audit = { tenantId: context.tenantId, actorUserId: context.userId };
        await writeAudit(tx, {
          ...audit,
          action: 'payment.refunded',
          entityType: 'Payment',
          entityId: payment.id,
        });
        if (booking.status !== 'CONFIRMED') return;
        if (!(await bookings.moveStatus(booking.id, 'CONFIRMED', 'CANCELLED'))) throw new LostRace();
        const slots = new SlotRepository(tx, context);
        const slot = await slots.find(booking.slotId);
        if (!slot || !(await slots.adjustBooked(slot, -booking.partySize))) throw new LostRace();
        await writeAudit(tx, {
          ...audit,
          action: 'booking.status_changed',
          entityType: 'Booking',
          entityId: booking.id,
          metadata: { from: 'CONFIRMED', to: 'CANCELLED' },
        });
        if (booking.customerEmail !== null) {
          const outbox = new OutboxRepository(tx, context);
          const booked = bookedOf(booking, booking.slot);
          await outbox.add(bookingRefunded(await outbox.business(), booked, booking.customerEmail));
        }
      }),
    ),
  );
}

// A member asks again for a refund that failed. Every try is counted, so that each asks Stripe
// with a key of its own; tries at the same moment share one, and so one refund.
export async function retryRefund(
  { prisma, payments }: CheckoutDeps,
  context: TenantContext,
  bookingId: string,
): Promise<void> {
  const booking = await new BookingRepository(prisma, context).find(bookingId);
  if (!booking) throw failure(404, 'Booking not found');
  const repository = new PaymentRepository(prisma, context);
  const payment = await repository.findByBooking(bookingId);
  if (!payment || payment.status !== 'REFUND_FAILED' || payment.paymentIntentId === null) {
    throw failure(409, 'This booking has no failed refund');
  }
  const tries = await repository.countAudited(payment.id, 'payment.refund_retried');
  const key = `refund-${payment.id}-${tries + 1}`;
  const audit = {
    tenantId: context.tenantId,
    actorUserId: context.userId,
    action: 'payment.refund_retried',
    entityType: 'Payment',
    entityId: payment.id,
  };
  let refund: { id: string };
  try {
    refund = await payments.refund(payment.stripeAccountId, payment.paymentIntentId, key);
  } catch (error) {
    if (!(error instanceof PaymentRefused)) throw error;
    await prisma.$transaction(async (tx) => {
      const moved = await new PaymentRepository(tx, context).move(
        payment.id,
        'REFUND_FAILED',
        'REFUND_FAILED',
        { refundFailure: error.message },
      );
      if (moved) await writeAudit(tx, { ...audit, metadata: { refunded: false } });
    });
    throw error;
  }
  await prisma.$transaction(async (tx) => {
    const moved = await new PaymentRepository(tx, context).move(
      payment.id,
      'REFUND_FAILED',
      'REFUNDED',
      { refundId: refund.id, refundFailure: null },
    );
    if (moved) await writeAudit(tx, { ...audit, metadata: { refunded: true } });
  });
}

// Stripe accepted a refund, then could not pay it out. The business is told, to try again.
export async function refundFailedLater(
  { prisma, origin }: CheckoutDeps,
  scope: TenantScope,
  refundId: string,
  reason: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const payments = new PaymentRepository(tx, scope);
    const payment = await payments.findByRefund(refundId);
    if (!payment || payment.status !== 'REFUNDED') return;
    if (!(await payments.move(payment.id, 'REFUNDED', 'REFUND_FAILED', { refundFailure: reason }))) {
      return;
    }
    await writeAudit(tx, {
      tenantId: scope.tenantId,
      actorUserId: null,
      action: 'payment.refund_failed',
      entityType: 'Payment',
      entityId: payment.id,
      metadata: { reason },
    });
    const booking = await new BookingRepository(tx, scope).find(payment.bookingId);
    if (!booking) return;
    const outbox = new OutboxRepository(tx, scope);
    const booked = bookedOf(booking, booking.slot);
    const link = linkTo(origin, booking.id);
    await outbox.add(refundFailed(await outbox.business(), booked, reason, link));
  });
}
