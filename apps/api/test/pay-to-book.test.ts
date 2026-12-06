import { randomUUID } from 'node:crypto';
import type { BookingConfirmationDto, PaymentStateDto } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { sweepHolds } from '../src/modules/payments/sweep.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createPackage, createSlot, createTenant } from './factories.js';
import { fakePayments, sessionObject, signedEvent, type FakePayments } from './fake-payments.js';
import { client, startApp, testEnv } from './helpers.js';
import { testDatabaseUrl, testStripe } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const MINUTE = 60_000;

async function business(stripe: FakePayments, takesPayment = true) {
  const tenant = await createTenant(prisma);
  const accountId = `acct_${tenant.id.replaceAll('-', '')}`;
  await prisma.tenant.update({
    where: { id: tenant.id },
    data: { stripeAccountId: accountId, chargesEnabled: takesPayment },
  });
  stripe.accounts.set(accountId, { email: tenant.contactEmail, chargesEnabled: takesPayment });
  const pkg = await createPackage(prisma, tenant.id, 'safari', true);
  return { tenant, accountId, pkg };
}

async function shop(capacity = 5, overrides: Record<string, string> = {}) {
  const stripe = fakePayments();
  const app = await startApp({ ...testStripe, ...overrides }, stripe.payments);
  const found = await business(stripe);
  const slot = await createSlot(prisma, found.tenant.id, found.pkg.id, capacity);
  return { stripe, app, ...found, slot };
}

function order(slotId: string, partySize = 2) {
  return {
    slotId,
    partySize,
    customerName: 'Amal Traveller',
    customerEmail: `amal-${randomUUID()}@example.com`,
  };
}

async function book(app: FastifyInstance, slug: string, body: object, key = randomUUID()) {
  const response = await client(app).send('POST', `/api/t/${slug}/bookings`, body, {
    'idempotency-key': key,
  });
  return { response, key, booking: response.json<{ booking: BookingConfirmationDto }>().booking };
}

const webhook = (app: FastifyInstance, { body, signature }: { body: string; signature: string }) =>
  app.inject({
    method: 'POST',
    url: '/api/stripe/webhook',
    payload: body,
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
  });

// What Stripe sends once the visitor has paid.
function completed(stripe: FakePayments, accountId: string, sessionId: string) {
  const session = stripe.pay(sessionId);
  return signedEvent({
    type: 'checkout.session.completed',
    account: accountId,
    object: sessionObject(session),
  });
}

// What Stripe sends once the session has run out at Stripe.
function expired(stripe: FakePayments, accountId: string, sessionId: string) {
  const session = stripe.sessions.get(sessionId);
  if (!session) throw new Error(`no session ${sessionId}`);
  if (session.status === 'open') session.status = 'expired';
  return signedEvent({
    type: 'checkout.session.expired',
    account: accountId,
    object: { ...sessionObject(session), status: 'expired' },
  });
}

const slotRow = (id: string) => prisma.slot.findUniqueOrThrow({ where: { id } });
const bookingRow = (tenantId: string, reference: string) =>
  prisma.booking.findFirstOrThrow({ where: { tenantId, reference }, include: { payment: true } });
const mails = (tenantId: string) =>
  prisma.emailOutbox.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } });
const audits = (tenantId: string, action: string) =>
  prisma.auditLog.findMany({ where: { tenantId, action } });

describe('paying to book', () => {
  it('at a business that takes payment, booking holds the places and starts one checkout', async () => {
    const { stripe, app, tenant, accountId, slot } = await shop();
    const before = Date.now();

    const { response, booking } = await book(app, tenant.slug, order(slot.id, 2));

    expect(response.statusCode, response.body).toBe(201);
    expect(booking.status).toBe('AWAITING_PAYMENT');
    expect((await slotRow(slot.id)).booked).toBe(2);
    expect(stripe.sessions.size).toBe(1);
    const [session] = [...stripe.sessions.values()];
    expect(booking.payment).toEqual({
      sessionId: session?.id,
      url: session?.url,
      expiresAt: expect.any(String),
    });
    const held = new Date(booking.payment?.expiresAt ?? 0).getTime();
    expect(held - before).toBeGreaterThanOrEqual(30 * MINUTE - 1000);
    expect(held - before).toBeLessThanOrEqual(30 * MINUTE + 5000);
    const row = await bookingRow(tenant.id, booking.reference);
    expect(row.payment).toMatchObject({
      status: 'OPEN',
      amountCents: 10_000,
      currency: 'USD',
      feeCents: 0,
      stripeAccountId: accountId,
      checkoutSessionId: session?.id,
    });
    expect(session?.start).toMatchObject({
      accountId,
      amountCents: 10_000,
      currency: 'USD',
      feeCents: 0,
      bookingId: row.id,
      reference: booking.reference,
      successUrl: `${testEnv().APP_ORIGIN}/t/${tenant.slug}/booked?paid={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${testEnv().APP_ORIGIN}/t/${tenant.slug}/booked`,
    });
    expect(session?.start.idempotencyKey).toMatch(new RegExp(`^checkout-${row.payment?.id}-`));
    // Stripe refuses a Checkout Session that runs out sooner than 30 minutes after it is made.
    expect(session?.start.expiresAt.getTime() ?? 0).toBeGreaterThanOrEqual(Date.now() + 30 * MINUTE);
    expect(await mails(tenant.id)).toEqual([]);
  });

  it("takes the platform's fee from the price", async () => {
    const { stripe, app, tenant, slot } = await shop(5, { PLATFORM_FEE_BPS: '250' });
    await book(app, tenant.slug, order(slot.id, 2));
    expect([...stripe.sessions.values()][0]?.start.feeCents).toBe(250);
  });

  it('the same request sent again gets the same session', async () => {
    const { stripe, app, tenant, slot } = await shop();
    const body = order(slot.id);
    const first = await book(app, tenant.slug, body);

    const again = await book(app, tenant.slug, body, first.key);

    expect(again.response.statusCode).toBe(201);
    expect(again.booking.payment).toEqual(first.booking.payment);
    expect(stripe.sessions.size).toBe(1);
    expect((await slotRow(slot.id)).booked).toBe(2);
  });

  it('Stripe down: 503, places held, the same request again starts the session', async () => {
    const { stripe, app, tenant, slot } = await shop();
    const body = order(slot.id);
    stripe.down = true;

    const first = await book(app, tenant.slug, body);

    expect(first.response.statusCode).toBe(503);
    expect(first.response.json()).toEqual({
      error: { code: 'UNAVAILABLE', message: 'Stripe did not answer, please try again' },
    });
    expect((await slotRow(slot.id)).booked).toBe(2);
    stripe.down = false;

    const again = await book(app, tenant.slug, body, first.key);

    expect(again.response.statusCode, again.response.body).toBe(201);
    expect(again.booking.status).toBe('AWAITING_PAYMENT');
    expect(again.booking.payment?.sessionId).toBe([...stripe.sessions.keys()][0]);
    expect(stripe.sessions.size).toBe(1);
    expect((await slotRow(slot.id)).booked).toBe(2);
  });

  it("a checkout Stripe refuses is not explained to the visitor in Stripe's words", async () => {
    const { stripe, app, tenant, accountId, slot } = await shop();
    stripe.refuseCheckout = `The account ${accountId} cannot currently make live charges.`;

    const { response } = await book(app, tenant.slug, order(slot.id));

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      error: { code: 'CONFLICT', message: 'This business cannot take payment right now' },
    });
    expect(response.body).not.toContain(accountId);
  });

  it('a paid session confirms the booking, mails both, once even if sent twice', async () => {
    const { stripe, app, tenant, accountId, slot } = await shop();
    const body = order(slot.id);
    const { booking } = await book(app, tenant.slug, body);
    const event = completed(stripe, accountId, booking.payment?.sessionId ?? '');

    expect((await webhook(app, event)).statusCode).toBe(200);
    expect((await webhook(app, event)).statusCode).toBe(200);
    // The same news in another event, as Stripe may send.
    const session = stripe.sessions.get(booking.payment?.sessionId ?? '');
    const other = signedEvent({
      type: 'checkout.session.completed',
      account: accountId,
      object: sessionObject(session ?? stripe.pay('')),
    });
    expect((await webhook(app, other)).statusCode).toBe(200);

    const row = await bookingRow(tenant.id, booking.reference);
    expect(row.status).toBe('CONFIRMED');
    expect(row.payment).toMatchObject({ status: 'PAID', paymentIntentId: session?.paymentIntentId });
    expect((await slotRow(slot.id)).booked).toBe(2);
    expect((await mails(tenant.id)).map(({ toEmail, subject }) => ({ toEmail, subject }))).toEqual(
      expect.arrayContaining([
        { toEmail: body.customerEmail, subject: `Your booking is confirmed ${booking.reference}` },
        { toEmail: tenant.contactEmail, subject: `New paid booking ${booking.reference}` },
      ]),
    );
    expect(await mails(tenant.id)).toHaveLength(2);
    expect(await audits(tenant.id, 'payment.paid')).toHaveLength(1);
    expect(await audits(tenant.id, 'booking.status_changed')).toMatchObject([
      { actorUserId: null, metadata: { from: 'AWAITING_PAYMENT', to: 'CONFIRMED' } },
    ]);
  });

  it('completed and expired arriving together: confirmed once, places released never', async () => {
    const { stripe, app, tenant, accountId, slot } = await shop();
    const { booking } = await book(app, tenant.slug, order(slot.id));
    const sessionId = booking.payment?.sessionId ?? '';
    const paid = completed(stripe, accountId, sessionId);
    const ranOut = signedEvent({
      type: 'checkout.session.expired',
      account: accountId,
      object: { ...sessionObject(stripe.sessions.get(sessionId) ?? stripe.pay('')), status: 'expired' },
    });

    const answers = await Promise.all([webhook(app, ranOut), webhook(app, paid)]);

    expect(answers.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
    const row = await bookingRow(tenant.id, booking.reference);
    expect(row.status).toBe('CONFIRMED');
    expect(row.payment?.status).toBe('PAID');
    expect((await slotRow(slot.id)).booked).toBe(2);
    expect(stripe.refunds.size).toBe(0);
    expect(await mails(tenant.id)).toHaveLength(2);
  });

  it('an expired session releases the places and mails nobody', async () => {
    const { stripe, app, tenant, accountId, slot } = await shop();
    const { booking } = await book(app, tenant.slug, order(slot.id));

    const response = await webhook(app, expired(stripe, accountId, booking.payment?.sessionId ?? ''));

    expect(response.statusCode).toBe(200);
    const row = await bookingRow(tenant.id, booking.reference);
    expect(row.status).toBe('CANCELLED');
    expect(row.payment?.status).toBe('EXPIRED');
    expect((await slotRow(slot.id)).booked).toBe(0);
    expect(await mails(tenant.id)).toEqual([]);
    expect(await audits(tenant.id, 'payment.expired')).toHaveLength(1);
  });

  it('a payment after the release is refunded, the date not oversold, the customer told', async () => {
    const { stripe, app, tenant, accountId, slot } = await shop(2);
    const body = order(slot.id, 2);
    const { booking } = await book(app, tenant.slug, body);
    const sessionId = booking.payment?.sessionId ?? '';
    await webhook(app, expired(stripe, accountId, sessionId));
    // Somebody else takes the places meanwhile.
    const second = await book(app, tenant.slug, order(slot.id, 2));
    expect(second.response.statusCode).toBe(201);

    const response = await webhook(app, completed(stripe, accountId, sessionId));

    expect(response.statusCode, response.body).toBe(200);
    const row = await bookingRow(tenant.id, booking.reference);
    expect(row.status).toBe('CANCELLED');
    const intent = stripe.sessions.get(sessionId)?.paymentIntentId;
    const [refund] = [...stripe.refunds.entries()];
    expect(refund?.[1]).toEqual({ accountId, paymentIntentId: intent, key: `refund-${row.payment?.id}` });
    expect(row.payment).toMatchObject({
      status: 'REFUNDED',
      paymentIntentId: intent,
      refundId: refund?.[0],
    });
    expect((await slotRow(slot.id)).booked).toBe(2);
    expect((await mails(tenant.id)).map(({ toEmail, subject }) => ({ toEmail, subject }))).toEqual([
      { toEmail: body.customerEmail, subject: `Your payment was refunded ${booking.reference}` },
    ]);
    expect((await mails(tenant.id))[0]?.text).toContain(
      'arrived after your hold ran out. It has been refunded in full; the date was not booked.',
    );
    expect(await audits(tenant.id, 'payment.late_refunded')).toHaveLength(1);
  });

  it('a late payment Stripe refuses to refund is marked failed and the business told', async () => {
    const { stripe, app, tenant, accountId, slot } = await shop();
    const { booking } = await book(app, tenant.slug, order(slot.id));
    const sessionId = booking.payment?.sessionId ?? '';
    await webhook(app, expired(stripe, accountId, sessionId));
    stripe.refuseRefund = 'Charge ch_1 has been disputed';

    const response = await webhook(app, completed(stripe, accountId, sessionId));

    expect(response.statusCode).toBe(200);
    const row = await bookingRow(tenant.id, booking.reference);
    expect(row.payment).toMatchObject({
      status: 'REFUND_FAILED',
      refundFailure: 'Charge ch_1 has been disputed',
    });
    const [mail] = await mails(tenant.id);
    expect(mail).toMatchObject({
      toEmail: tenant.contactEmail,
      subject: `A refund failed for booking ${booking.reference}`,
    });
    expect(mail?.text).toContain(
      `A refund of $100.00 for booking ${booking.reference} failed: Charge ch_1 has been disputed. Open the booking to try again.`,
    );
    expect(await audits(tenant.id, 'payment.refund_failed')).toHaveLength(1);
  });

  it('a late payment while Stripe is down is answered with an error, so Stripe sends it again', async () => {
    const { stripe, app, tenant, accountId, slot } = await shop();
    const { booking } = await book(app, tenant.slug, order(slot.id));
    const sessionId = booking.payment?.sessionId ?? '';
    await webhook(app, expired(stripe, accountId, sessionId));
    const event = completed(stripe, accountId, sessionId);
    stripe.down = true;

    expect((await webhook(app, event)).statusCode).toBe(503);
    expect((await bookingRow(tenant.id, booking.reference)).payment?.status).toBe('EXPIRED');
    stripe.down = false;

    expect((await webhook(app, event)).statusCode).toBe(200);
    expect((await bookingRow(tenant.id, booking.reference)).payment?.status).toBe('REFUNDED');
    expect(stripe.refunds.size).toBe(1);
  });

  it("an event whose metadata names another business's booking changes nothing", async () => {
    const { stripe, app, tenant, accountId, slot } = await shop();
    const other = await business(stripe);
    const otherSlot = await createSlot(prisma, other.tenant.id, other.pkg.id, 5);
    const mine = await book(app, tenant.slug, order(slot.id));
    const theirs = await book(app, other.tenant.slug, order(otherSlot.id));
    const theirRow = await bookingRow(other.tenant.id, theirs.booking.reference);
    const session = stripe.pay(mine.booking.payment?.sessionId ?? '');

    const named = signedEvent({
      type: 'checkout.session.completed',
      account: accountId,
      object: { ...sessionObject(session), metadata: { bookingId: theirRow.id } },
    });
    const theirSession = stripe.pay(theirs.booking.payment?.sessionId ?? '');
    const borrowed = signedEvent({
      type: 'checkout.session.completed',
      account: accountId,
      object: sessionObject(theirSession),
    });

    expect((await webhook(app, named)).statusCode).toBe(200);
    expect((await webhook(app, borrowed)).statusCode).toBe(200);

    expect((await bookingRow(tenant.id, mine.booking.reference)).status).toBe('AWAITING_PAYMENT');
    expect((await bookingRow(other.tenant.id, theirs.booking.reference)).status).toBe(
      'AWAITING_PAYMENT',
    );
    expect(await mails(tenant.id)).toEqual([]);
    expect(await mails(other.tenant.id)).toEqual([]);
  });

  it('the sweep expires an open session past its hold, and confirms one that was paid', async () => {
    const { stripe, app, tenant, slot } = await shop(10);
    const open = await book(app, tenant.slug, order(slot.id));
    const paid = await book(app, tenant.slug, order(slot.id));
    const recent = await book(app, tenant.slug, order(slot.id));
    stripe.pay(paid.booking.payment?.sessionId ?? '');
    const now = new Date();
    const pastGrace = new Date(now.getTime() - 3 * MINUTE);
    for (const { booking } of [open, paid]) {
      await prisma.payment.updateMany({
        where: { checkoutSessionId: booking.payment?.sessionId },
        data: { expiresAt: pastGrace },
      });
    }
    // Within the two minutes of grace: Stripe's own event may still be on its way.
    await prisma.payment.updateMany({
      where: { checkoutSessionId: recent.booking.payment?.sessionId },
      data: { expiresAt: new Date(now.getTime() - MINUTE) },
    });

    await sweepHolds({ prisma, payments: stripe.payments, now, origin: testEnv().APP_ORIGIN, log: app.log });

    expect(stripe.sessions.get(open.booking.payment?.sessionId ?? '')?.status).toBe('expired');
    expect((await bookingRow(tenant.id, open.booking.reference)).status).toBe('CANCELLED');
    expect((await bookingRow(tenant.id, paid.booking.reference)).status).toBe('CONFIRMED');
    expect((await bookingRow(tenant.id, recent.booking.reference)).status).toBe('AWAITING_PAYMENT');
    expect((await slotRow(slot.id)).booked).toBe(4);
  });

  it('a hold whose session Stripe no longer knows is released, and does not block the others', async () => {
    const { stripe, app, tenant, slot } = await shop(10);
    const lost = await book(app, tenant.slug, order(slot.id));
    const open = await book(app, tenant.slug, order(slot.id));
    await prisma.payment.updateMany({
      where: { tenantId: tenant.id },
      data: { expiresAt: new Date(Date.now() - 3 * MINUTE) },
    });
    stripe.sessions.delete(lost.booking.payment?.sessionId ?? '');

    await sweepHolds({ prisma, payments: stripe.payments, now: new Date(), origin: testEnv().APP_ORIGIN, log: app.log });

    expect((await bookingRow(tenant.id, lost.booking.reference)).status).toBe('CANCELLED');
    expect((await bookingRow(tenant.id, open.booking.reference)).status).toBe('CANCELLED');
    expect((await slotRow(slot.id)).booked).toBe(0);
  });

  it('the sweep confirms a session paid at the moment it is expired', async () => {
    const { stripe, app, tenant, slot } = await shop();
    const { booking } = await book(app, tenant.slug, order(slot.id));
    const sessionId = booking.payment?.sessionId ?? '';
    await prisma.payment.updateMany({
      where: { checkoutSessionId: sessionId },
      data: { expiresAt: new Date(Date.now() - 3 * MINUTE) },
    });
    stripe.beforeExpire = (session) => {
      if (session.id === sessionId) stripe.pay(sessionId);
    };

    await sweepHolds({
      prisma,
      payments: stripe.payments,
      now: new Date(),
      origin: testEnv().APP_ORIGIN,
      log: app.log,
    });

    expect((await bookingRow(tenant.id, booking.reference)).status).toBe('CONFIRMED');
    expect((await slotRow(slot.id)).booked).toBe(2);
  });

  it('the status by session id: this business only, and it follows the booking', async () => {
    const { stripe, app, tenant, accountId, slot } = await shop();
    const other = await business(stripe);
    const { booking } = await book(app, tenant.slug, order(slot.id));
    const sessionId = booking.payment?.sessionId ?? '';
    const status = async (slug: string) => {
      const response = await app.inject({ url: `/api/t/${slug}/checkout/${sessionId}` });
      return { code: response.statusCode, payment: response.json<{ payment?: PaymentStateDto }>().payment };
    };

    expect(await status(tenant.slug)).toEqual({
      code: 200,
      payment: { status: 'AWAITING_PAYMENT', reference: booking.reference },
    });
    expect((await status(other.tenant.slug)).code).toBe(404);
    await webhook(app, completed(stripe, accountId, sessionId));
    expect((await status(tenant.slug)).payment?.status).toBe('CONFIRMED');
    const unknown = await app.inject({ url: `/api/t/${tenant.slug}/checkout/cs_test_${'x'.repeat(24)}` });
    expect(unknown.statusCode).toBe(404);
  });

  it.each([0, 20])(
    'a tour priced at %i cents is below what Stripe takes, so it is requested, not paid for',
    async (priceCents) => {
      const { stripe, app, tenant, pkg, slot } = await shop();
      await prisma.package.update({ where: { id: pkg.id }, data: { priceCents } });

      const { response, booking } = await book(app, tenant.slug, order(slot.id));

      expect(response.statusCode).toBe(201);
      expect(booking.status).toBe('PENDING');
      expect(booking.payment).toBeNull();
      expect(stripe.calls).toEqual([]);
      expect(await prisma.payment.count({ where: { tenantId: tenant.id } })).toBe(0);
      expect(await mails(tenant.id)).toHaveLength(2);
    },
  );

  it('a business without Stripe still takes requests as before', async () => {
    const stripe = fakePayments();
    const app = await startApp(testStripe, stripe.payments);
    const { tenant, pkg } = await business(stripe, false);
    const slot = await createSlot(prisma, tenant.id, pkg.id, 5);

    const { response, booking } = await book(app, tenant.slug, order(slot.id));

    expect(response.statusCode).toBe(201);
    expect(booking.status).toBe('PENDING');
    expect(booking.payment).toBeNull();
    expect(stripe.calls).toEqual([]);
    expect(await mails(tenant.id)).toHaveLength(2);
  });
});
