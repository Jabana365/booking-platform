import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { describe, expect, it, onTestFinished } from 'vitest';
import { loadEnv, type StripeEnv } from '../src/config/env.js';
import {
  BadSignature,
  createPayments,
  PaymentsUnavailable,
  type CheckoutStart,
} from '../src/plugins/stripe.js';
import { testDatabaseUrl, testRedisUrl, testStripe } from './test-env.js';

function stripeEnv(overrides: Record<string, string> = {}): StripeEnv {
  const env = loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: testDatabaseUrl,
    REDIS_URL: testRedisUrl,
    APP_ORIGIN: 'http://localhost',
    JWT_ACCESS_SECRET: 'j'.repeat(32),
    COOKIE_SECRET: 'c'.repeat(32),
    ...testStripe,
    ...overrides,
  });
  if (!env.stripe) throw new Error('Stripe settings missing');
  return env.stripe;
}

const standin = testStripe.STRIPE_API_URL;
const payments = createPayments(stripeEnv());

interface Sent {
  method: string;
  path: string;
  account: string | null;
  body: Record<string, string>;
}
async function lastSent(path: string): Promise<Sent> {
  const { requests } = (await (await fetch(`${standin}/_test/requests`)).json()) as { requests: Sent[] };
  const found = requests.findLast((request) => request.path === path);
  if (!found) throw new Error(`nothing sent to ${path}`);
  return found;
}

const start = (overrides: Partial<CheckoutStart> = {}): CheckoutStart => ({
  accountId: 'acct_shop',
  idempotencyKey: `checkout-${randomUUID()}`,
  amountCents: 5000,
  currency: 'EUR',
  feeCents: 0,
  title: 'Desert safari',
  bookingId: randomUUID(),
  reference: 'ABCD2345',
  expiresAt: new Date(Date.now() + 30 * 60_000),
  successUrl: 'http://localhost/t/shop/booked?paid={CHECKOUT_SESSION_ID}',
  cancelUrl: 'http://localhost/t/shop/booked',
  customerEmail: 'ana@example.com',
  ...overrides,
});

describe('the Stripe client', () => {
  it('creates an account with the controller properties of a Standard account', async () => {
    const { id } = await payments.createAccount(`account-${randomUUID()}`, 'owner@example.com');

    expect(id).toMatch(/^acct_/);
    expect((await lastSent('/v1/accounts')).body).toMatchObject({
      'controller[stripe_dashboard][type]': 'full',
      'controller[fees][payer]': 'account',
      'controller[losses][payments]': 'stripe',
      'controller[requirement_collection]': 'stripe',
      email: 'owner@example.com',
    });
    expect(await payments.canCharge(id)).toBe(false);
    const link = await payments.onboardingLink(id, 'http://localhost/back', 'http://localhost/again');
    expect(link).toContain(`/onboarding/${id}`);
  });

  it('starts checkout on the connected account with a 30-minute expiry, card only, and the fee', async () => {
    const asked = start({ feeCents: 125 });
    const session = await payments.startCheckout(asked);

    expect(session).toMatchObject({ status: 'open', paid: false, bookingId: asked.bookingId });
    expect(session.id).toMatch(/^cs_test_/);
    const sent = await lastSent('/v1/checkout/sessions');
    expect(sent.account).toBe('acct_shop');
    expect(sent.body).toMatchObject({
      mode: 'payment',
      'allowed_payment_method_types[0]': 'card',
      'line_items[0][price_data][currency]': 'eur',
      'line_items[0][price_data][unit_amount]': '5000',
      'line_items[0][quantity]': '1',
      'payment_intent_data[application_fee_amount]': '125',
      'metadata[bookingId]': asked.bookingId,
      'metadata[reference]': 'ABCD2345',
      customer_email: 'ana@example.com',
      expires_at: String(Math.floor(asked.expiresAt.getTime() / 1000)),
    });

    await payments.startCheckout(start());
    expect((await lastSent('/v1/checkout/sessions')).body).not.toHaveProperty(
      'payment_intent_data[application_fee_amount]',
    );
  });

  it('the same idempotency key starts one session', async () => {
    const asked = start();
    const first = await payments.startCheckout(asked);
    const second = await payments.startCheckout(asked);
    expect(second.id).toBe(first.id);
  });

  it('reads, expires and refunds on the connected account', async () => {
    const session = await payments.startCheckout(start());
    await fetch(`${standin}/_test/pay/${session.id}`, { method: 'POST' });
    const paid = await payments.readCheckout('acct_shop', session.id);
    expect(paid).toMatchObject({ status: 'complete', paid: true });
    expect(paid.paymentIntentId).toMatch(/^pi_/);

    const refund = await payments.refund('acct_shop', paid.paymentIntentId ?? '', `refund-${randomUUID()}`);
    expect(refund.id).toMatch(/^re_/);

    const open = await payments.startCheckout(start());
    expect(await payments.expireCheckout('acct_shop', open.id)).toMatchObject({ status: 'expired' });
  });

  it('Stripe down: PaymentsUnavailable within 10 seconds', async () => {
    await fetch(`${standin}/_test/down`, { method: 'POST' });
    onTestFinished(async () => {
      await fetch(`${standin}/_test/up`, { method: 'POST' });
    });
    const began = Date.now();

    await expect(payments.startCheckout(start())).rejects.toBeInstanceOf(PaymentsUnavailable);
    expect(Date.now() - began).toBeLessThan(10_000);
  });

  it('a bad signature is refused, a good one gives the event', () => {
    const payload = JSON.stringify({
      id: 'evt_1',
      object: 'event',
      type: 'account.updated',
      account: 'acct_shop',
      data: { object: { id: 'acct_shop', charges_enabled: true } },
    });
    const signature = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: testStripe.STRIPE_WEBHOOK_SECRET,
    });
    const wrong = Stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_other' });

    expect(payments.verifyEvent(Buffer.from(payload), signature)).toEqual({
      id: 'evt_1',
      type: 'account.updated',
      account: 'acct_shop',
      object: { id: 'acct_shop', charges_enabled: true },
    });
    expect(() => payments.verifyEvent(Buffer.from(payload), wrong)).toThrow(BadSignature);
    expect(() => payments.verifyEvent(Buffer.from(payload), undefined)).toThrow(BadSignature);
    expect(() => payments.verifyEvent(Buffer.from(`${payload} `), signature)).toThrow(BadSignature);
  });
});
