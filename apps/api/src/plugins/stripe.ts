import Stripe from 'stripe';
import type { StripeEnv } from '../config/env.js';

// The only code that talks to Stripe. Every payment and refund is made on the business's own
// connected account (direct charges); the platform keeps no money and only adds a fee, if any.

export interface CheckoutStart {
  accountId: string;
  idempotencyKey: string;
  amountCents: number;
  currency: string;
  feeCents: number;
  title: string;
  bookingId: string;
  reference: string;
  expiresAt: Date;
  successUrl: string;
  cancelUrl: string;
  // Null once the customer has been erased.
  customerEmail: string | null;
}

export interface CheckoutState {
  id: string;
  url: string | null;
  status: 'open' | 'complete' | 'expired';
  paid: boolean;
  paymentIntentId: string | null;
  bookingId: string | null;
}

export interface StripeEventInput {
  id: string;
  type: string;
  account: string | null;
  object: Record<string, unknown>;
}

export interface Payments {
  createAccount(idempotencyKey: string, email: string): Promise<{ id: string }>;
  onboardingLink(accountId: string, returnUrl: string, refreshUrl: string): Promise<string>;
  canCharge(accountId: string): Promise<boolean>;
  startCheckout(start: CheckoutStart): Promise<CheckoutState>;
  readCheckout(accountId: string, sessionId: string): Promise<CheckoutState>;
  expireCheckout(accountId: string, sessionId: string): Promise<CheckoutState>;
  refund(accountId: string, paymentIntentId: string, idempotencyKey: string): Promise<{ id: string }>;
  verifyEvent(rawBody: Buffer, signature: string | undefined): StripeEventInput;
}

export class BadSignature extends Error {}
// Stripe could not be reached, or could not answer now: the same request may be sent again.
export class PaymentsUnavailable extends Error {}
// Stripe answered that this cannot be done; the message is Stripe's.
export class PaymentRefused extends Error {}

function toCheckoutState(session: Stripe.Checkout.Session): CheckoutState {
  const intent = session.payment_intent;
  return {
    id: session.id,
    url: session.url,
    // Stripe may add states; any other than these two still takes a payment.
    status: session.status === 'complete' ? 'complete' : session.status === 'expired' ? 'expired' : 'open',
    paid: session.payment_status === 'paid',
    paymentIntentId: typeof intent === 'string' ? intent : (intent?.id ?? null),
    bookingId: session.metadata?.bookingId ?? null,
  };
}

// 4xx that are about the request itself are refusals; anything else may pass if tried again. A
// wrong key (401/403) is the site's fault, so it is not shown to an owner as Stripe's answer.
async function asked<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof Stripe.errors.StripeError) {
      const status = error.statusCode;
      if (status !== undefined && [400, 402, 404].includes(status)) {
        throw new PaymentRefused(error.message, { cause: error });
      }
      throw new PaymentsUnavailable('Stripe did not answer', { cause: error });
    }
    throw error;
  }
}

export function createPayments(settings: StripeEnv): Payments {
  const api = settings.apiUrl === undefined ? undefined : new URL(settings.apiUrl);
  const stripe = new Stripe(settings.secretKey, {
    // Once more after a dropped connection, and never long enough to keep a visitor waiting.
    maxNetworkRetries: 1,
    timeout: 8000,
    telemetry: false,
    ...(api && {
      host: api.hostname,
      port: api.port || (api.protocol === 'https:' ? 443 : 80),
      protocol: api.protocol === 'https:' ? 'https' : 'http',
    }),
  });

  return {
    createAccount: (idempotencyKey, email) =>
      asked(() =>
        stripe.accounts.create(
          {
            email,
            // What a "Standard" account was: the business has Stripe's full dashboard, pays
            // Stripe's fees and carries its own losses, and Stripe collects its details.
            controller: {
              stripe_dashboard: { type: 'full' },
              fees: { payer: 'account' },
              losses: { payments: 'stripe' },
              requirement_collection: 'stripe',
            },
          },
          { idempotencyKey },
        ),
      ).then(({ id }) => ({ id })),

    onboardingLink: (accountId, returnUrl, refreshUrl) =>
      asked(() =>
        stripe.accountLinks.create({
          account: accountId,
          type: 'account_onboarding',
          return_url: returnUrl,
          refresh_url: refreshUrl,
        }),
      ).then(({ url }) => url),

    canCharge: (accountId) =>
      asked(() => stripe.accounts.retrieve(accountId)).then((account) => account.charges_enabled),

    startCheckout: (start) =>
      asked(() =>
        stripe.checkout.sessions.create(
          {
            mode: 'payment',
            // Paid or not when the session completes: no method that settles days later.
            allowed_payment_method_types: ['card'],
            line_items: [
              {
                quantity: 1,
                price_data: {
                  currency: start.currency.toLowerCase(),
                  unit_amount: start.amountCents,
                  product_data: { name: start.title },
                },
              },
            ],
            ...(start.customerEmail !== null && { customer_email: start.customerEmail }),
            expires_at: Math.floor(start.expiresAt.getTime() / 1000),
            metadata: { bookingId: start.bookingId, reference: start.reference },
            ...(start.feeCents > 0 && {
              payment_intent_data: { application_fee_amount: start.feeCents },
            }),
            success_url: start.successUrl,
            cancel_url: start.cancelUrl,
          },
          { stripeAccount: start.accountId, idempotencyKey: start.idempotencyKey },
        ),
      ).then(toCheckoutState),

    readCheckout: (accountId, sessionId) =>
      asked(() =>
        stripe.checkout.sessions.retrieve(sessionId, {}, { stripeAccount: accountId }),
      ).then(toCheckoutState),

    expireCheckout: (accountId, sessionId) =>
      asked(() =>
        stripe.checkout.sessions.expire(sessionId, {}, { stripeAccount: accountId }),
      ).then(toCheckoutState),

    refund: (accountId, paymentIntentId, idempotencyKey) =>
      asked(() =>
        stripe.refunds.create(
          { payment_intent: paymentIntentId },
          { stripeAccount: accountId, idempotencyKey },
        ),
      ).then(({ id }) => ({ id })),

    verifyEvent(rawBody, signature) {
      if (signature === undefined) throw new BadSignature('No signature');
      let event: Stripe.Event;
      try {
        event = stripe.webhooks.constructEvent(rawBody, signature, settings.webhookSecret);
      } catch (error) {
        throw new BadSignature('Bad signature', { cause: error });
      }
      return {
        id: event.id,
        type: event.type,
        account: event.account ?? null,
        object: event.data.object as unknown as Record<string, unknown>,
      };
    },
  };
}
