import { publicScope, type TenantScope } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import type { StripeEventInput } from '../../plugins/stripe.js';
import { paid, settle, type CheckoutDeps } from './checkout.js';
import { storeCharges } from './connect.js';
import { refundFailedLater } from './refunds.js';
import { findBusinessByAccount, PaymentRepository } from './repository.js';

export interface EventDeps extends CheckoutDeps {
  cache: Cache;
}

// Stripe sends an event again until it is answered 200, and may send one twice anyway. An event
// already recorded is not acted on again, so news replayed late cannot undo what came after it.
// It is recorded only once acted on, so that one whose effect failed is acted on when Stripe tries
// again: every effect below changes nothing a second time, which also covers two copies at once.
export async function handleEvent(deps: EventDeps, event: StripeEventInput): Promise<void> {
  if (await deps.prisma.stripeEvent.findUnique({ where: { id: event.id } })) return;
  await act(deps, event);
  await deps.prisma.stripeEvent.createMany({
    data: [{ id: event.id, type: event.type, account: event.account }],
    skipDuplicates: true,
  });
}

async function act(deps: EventDeps, event: StripeEventInput): Promise<void> {
  switch (event.type) {
    case 'account.updated':
      return accountUpdated(deps, event);
    case 'checkout.session.completed':
    case 'checkout.session.expired':
      return sessionEnded(deps, event);
    case 'refund.updated':
    case 'refund.failed':
      return refundChanged(deps, event);
    default:
      return;
  }
}

// The verified event's account names the business, as the slug does on the storefront.
async function businessOf({ prisma, log }: EventDeps, event: StripeEventInput) {
  const business = event.account === null ? null : await findBusinessByAccount(prisma, event.account);
  if (!business) log.warn({ event: event.id, account: event.account }, 'Stripe event for an unknown account');
  return business;
}

async function accountUpdated(deps: EventDeps, event: StripeEventInput): Promise<void> {
  const business = await businessOf(deps, event);
  if (!business) return;
  const chargesEnabled = event.object.charges_enabled === true;
  const scope: TenantScope = publicScope(business.id);
  const changed = await deps.prisma.$transaction((tx) => storeCharges(tx, scope, chargesEnabled, null));
  if (changed) await deps.cache.forget(`business:${business.slug}`);
}

const text = (value: unknown) => (typeof value === 'string' ? value : null);

// The payment is looked up within the business the event's account names, by the session's id,
// and must be for the booking the session says it pays for.
async function sessionEnded(deps: EventDeps, event: StripeEventInput): Promise<void> {
  const business = await businessOf(deps, event);
  if (!business) return;
  const scope = publicScope(business.id);
  const sessionId = text(event.object.id);
  const payment = sessionId && (await new PaymentRepository(deps.prisma, scope).findBySession(sessionId));
  const metadata = event.object.metadata as Record<string, unknown> | null | undefined;
  if (!payment || text(metadata?.bookingId) !== payment.bookingId) {
    deps.log.warn({ event: event.id, session: sessionId }, 'Stripe event for no payment of this business');
    return;
  }
  const intent = text(event.object.payment_intent);
  if (event.type === 'checkout.session.completed') {
    if (event.object.payment_status === 'paid' && intent !== null) {
      await paid(deps, scope, payment.id, intent);
    }
    return;
  }
  // An expired event may arrive after the session was paid: Stripe is asked what is true now.
  await settle(deps, scope, payment, { expire: false });
}

// Only a refund that failed after it was accepted changes anything; one that succeeded was
// already counted as refunded.
async function refundChanged(deps: EventDeps, event: StripeEventInput): Promise<void> {
  if (event.object.status !== 'failed') return;
  const business = await businessOf(deps, event);
  const refundId = text(event.object.id);
  if (!business || refundId === null) return;
  const reason = text(event.object.failure_reason) ?? 'unknown';
  await refundFailedLater(deps, publicScope(business.id), refundId, reason);
}
