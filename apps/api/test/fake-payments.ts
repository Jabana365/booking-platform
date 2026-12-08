import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import {
  createPayments,
  PaymentRefused,
  PaymentsUnavailable,
  type CheckoutStart,
  type CheckoutState,
  type Payments,
} from '../src/plugins/stripe.js';
import { testStripe } from './test-env.js';

const id = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`;

export interface FakeSession extends CheckoutState {
  accountId: string;
  start: CheckoutStart;
}

// Stripe as the API's tests need it: in memory, able to be down or to refuse, and signing events
// with the secret in test-env, checked by the real SDK.
export function fakePayments() {
  const real = createPayments({
    secretKey: testStripe.STRIPE_SECRET_KEY,
    webhookSecret: testStripe.STRIPE_WEBHOOK_SECRET,
    feeBps: 0,
  });
  const accounts = new Map<string, { email: string; chargesEnabled: boolean }>();
  const sessions = new Map<string, FakeSession>();
  const refunds = new Map<string, { accountId: string; paymentIntentId: string; key: string }>();
  const remembered = new Map<string, unknown>();
  const fake = {
    accounts,
    sessions,
    refunds,
    calls: [] as string[],
    down: false,
    // When set, refunds are refused with this message, as Stripe refuses one.
    refuseRefund: undefined as string | undefined,
    // When set, starting a checkout is refused with this message.
    refuseCheckout: undefined as string | undefined,
    // Runs just before a session is expired, as if something happened at Stripe meanwhile.
    beforeExpire: undefined as ((session: FakeSession) => void) | undefined,
  };

  function reachable(call: string) {
    fake.calls.push(call);
    if (fake.down) throw new PaymentsUnavailable('Stripe did not answer');
  }
  function once<T>(key: string, make: () => T): T {
    if (!remembered.has(key)) remembered.set(key, make());
    return remembered.get(key) as T;
  }
  function session(accountId: string, sessionId: string): FakeSession {
    const found = sessions.get(sessionId);
    if (!found || found.accountId !== accountId) throw new PaymentRefused('No such checkout.session');
    return found;
  }
  const state = ({ id, url, status, paid, paymentIntentId, bookingId }: FakeSession): CheckoutState => ({
    id,
    url,
    status,
    paid,
    paymentIntentId,
    bookingId,
  });

  const payments: Payments = {
    async createAccount(key, email) {
      reachable('createAccount');
      return once(`account|${key}`, () => {
        const account = { id: id('acct') };
        accounts.set(account.id, { email, chargesEnabled: false });
        return account;
      });
    },
    async onboardingLink(accountId, returnUrl) {
      reachable('onboardingLink');
      return `https://connect.stripe.test/onboarding/${accountId}?return=${encodeURIComponent(returnUrl)}`;
    },
    async canCharge(accountId) {
      reachable('canCharge');
      return accounts.get(accountId)?.chargesEnabled ?? false;
    },
    async startCheckout(start) {
      reachable('startCheckout');
      if (fake.refuseCheckout !== undefined) throw new PaymentRefused(fake.refuseCheckout);
      return state(
        once(`checkout|${start.accountId}|${start.idempotencyKey}`, () => {
          const made: FakeSession = {
            id: id('cs_test'),
            url: `https://checkout.stripe.test/${start.bookingId}`,
            status: 'open',
            paid: false,
            paymentIntentId: null,
            bookingId: start.bookingId,
            accountId: start.accountId,
            start,
          };
          sessions.set(made.id, made);
          return made;
        }),
      );
    },
    async readCheckout(accountId, sessionId) {
      reachable('readCheckout');
      return state(session(accountId, sessionId));
    },
    async expireCheckout(accountId, sessionId) {
      reachable('expireCheckout');
      const found = session(accountId, sessionId);
      fake.beforeExpire?.(found);
      if (found.status !== 'open') throw new PaymentRefused('Only open Checkout Sessions can be expired.');
      found.status = 'expired';
      return state(found);
    },
    async refund(accountId, paymentIntentId, key) {
      reachable('refund');
      if (fake.refuseRefund !== undefined) throw new PaymentRefused(fake.refuseRefund);
      return once(`refund|${accountId}|${key}`, () => {
        const refund = { id: id('re') };
        refunds.set(refund.id, { accountId, paymentIntentId, key });
        return refund;
      });
    },
    verifyEvent: (body, signature) => real.verifyEvent(body, signature),
  };

  return Object.assign(fake, {
    payments,
    // Finishing onboarding at Stripe.
    enable(accountId: string) {
      const account = accounts.get(accountId);
      if (account) account.chargesEnabled = true;
    },
    // The visitor paying at Stripe.
    pay(sessionId: string): FakeSession {
      const found = sessions.get(sessionId);
      if (!found) throw new Error(`no session ${sessionId}`);
      found.status = 'complete';
      found.paid = true;
      found.paymentIntentId = id('pi');
      return found;
    },
  });
}

export type FakePayments = ReturnType<typeof fakePayments>;

// An event as Stripe sends it to the webhook, with its signature.
export function signedEvent(event: {
  type: string;
  account: string | null;
  object: Record<string, unknown>;
  id?: string;
}): { body: string; signature: string } {
  const body = JSON.stringify({
    id: event.id ?? id('evt'),
    object: 'event',
    type: event.type,
    account: event.account ?? undefined,
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    data: { object: event.object },
  });
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload: body,
    secret: testStripe.STRIPE_WEBHOOK_SECRET,
  });
  return { body, signature };
}

// A Checkout Session as the webhook carries it.
export function sessionObject(session: FakeSession): Record<string, unknown> {
  return {
    id: session.id,
    object: 'checkout.session',
    status: session.status,
    payment_status: session.paid ? 'paid' : 'unpaid',
    payment_intent: session.paymentIntentId,
    metadata: { bookingId: session.bookingId, reference: session.start.reference },
  };
}
