import { randomUUID } from 'node:crypto';
import type { BookingConfirmationDto, BookingDto } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrisma } from '../src/plugins/prisma.js';
import { createPackage, createSlot } from './factories.js';
import { fakePayments, sessionObject, signedEvent } from './fake-payments.js';
import { business, client, startApp } from './helpers.js';
import { testDatabaseUrl, testStripe } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

type Browser = Awaited<ReturnType<typeof business>>['owner']['browser'];

async function shop() {
  const stripe = fakePayments();
  const app = await startApp(testStripe, stripe.payments);
  const found = await business(app, prisma);
  const accountId = `acct_${found.tenant.id.replaceAll('-', '')}`;
  await prisma.tenant.update({
    where: { id: found.tenant.id },
    data: { stripeAccountId: accountId, chargesEnabled: true },
  });
  const pkg = await createPackage(prisma, found.tenant.id, 'safari', true);
  const slot = await createSlot(prisma, found.tenant.id, pkg.id, 5);
  return { stripe, app, accountId, slot, ...found };
}
type Shop = Awaited<ReturnType<typeof shop>>;

const webhook = (app: FastifyInstance, { body, signature }: { body: string; signature: string }) =>
  app.inject({
    method: 'POST',
    url: '/api/stripe/webhook',
    payload: body,
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
  });

// A visitor books two places; with `pay`, they pay and Stripe says so.
async function booked({ stripe, app, tenant, accountId, slot }: Shop, pay = true) {
  const customerEmail = `amal-${randomUUID()}@example.com`;
  const response = await client(app).send(
    'POST',
    `/api/t/${tenant.slug}/bookings`,
    { slotId: slot.id, partySize: 2, customerName: 'Amal Traveller', customerEmail },
    { 'idempotency-key': randomUUID() },
  );
  const confirmation = response.json<{ booking: BookingConfirmationDto }>().booking;
  const sessionId = confirmation.payment?.sessionId ?? '';
  if (pay) {
    const session = stripe.pay(sessionId);
    const event = signedEvent({
      type: 'checkout.session.completed',
      account: accountId,
      object: sessionObject(session),
    });
    expect((await webhook(app, event)).statusCode).toBe(200);
  }
  const row = await prisma.booking.findFirstOrThrow({
    where: { tenantId: tenant.id, reference: confirmation.reference },
    include: { payment: true },
  });
  return { id: row.id, reference: row.reference, payment: row.payment, sessionId, customerEmail };
}

const cancel = (browser: Browser, id: string) =>
  browser.send('PATCH', `/api/tenant/bookings/${id}`, { status: 'CANCELLED' });
const retry = (browser: Browser, id: string) =>
  browser.send('POST', `/api/tenant/bookings/${id}/refund`);
const shown = async (browser: Browser, id: string) =>
  (await browser.get(`/api/tenant/bookings/${id}`)).json<{ booking: BookingDto }>().booking;
const row = (id: string) =>
  prisma.booking.findUniqueOrThrow({ where: { id }, include: { payment: true, slot: true } });
const mails = (tenantId: string) =>
  prisma.emailOutbox.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } });
const audits = (tenantId: string, action: string) =>
  prisma.auditLog.findMany({ where: { tenantId, action } });

function refundFailedLater(shop: Shop, refundId: string, status = 'failed') {
  return signedEvent({
    type: status === 'failed' ? 'refund.failed' : 'refund.updated',
    account: shop.accountId,
    object: {
      id: refundId,
      object: 'refund',
      status,
      failure_reason: status === 'failed' ? 'expired_or_canceled_card' : null,
    },
  });
}

describe('cancelling a booking that was paid', () => {
  it('cancelling a paid booking refunds it and then cancels it, mailing the customer', async () => {
    const shop1 = await shop();
    const { stripe, tenant, owner } = shop1;
    const paid = await booked(shop1);

    const response = await cancel(owner.browser, paid.id);

    expect(response.statusCode, response.body).toBe(200);
    const booking = response.json<{ booking: BookingDto }>().booking;
    expect(booking.status).toBe('CANCELLED');
    expect(booking.payment).toEqual({
      status: 'REFUNDED',
      amountCents: 10_000,
      currency: 'USD',
      refundFailure: null,
    });
    const [[refundId, refund] = []] = [...stripe.refunds.entries()];
    expect(refund).toMatchObject({ paymentIntentId: paid.payment?.paymentIntentId });
    const after = await row(paid.id);
    expect(after.payment).toMatchObject({ status: 'REFUNDED', refundId });
    expect(after.slot.booked).toBe(0);
    const last = (await mails(tenant.id)).at(-1);
    expect(last).toMatchObject({
      toEmail: paid.customerEmail,
      subject: `Your booking was cancelled ${paid.reference}`,
    });
    expect(last?.text).toContain('Your payment has been refunded in full');
    expect(await audits(tenant.id, 'payment.refunded')).toMatchObject([
      { actorUserId: owner.user.id, entityId: paid.payment?.id },
    ]);
    expect(await audits(tenant.id, 'booking.status_changed')).toContainEqual(
      expect.objectContaining({
        actorUserId: owner.user.id,
        metadata: { from: 'CONFIRMED', to: 'CANCELLED' },
      }),
    );
  });

  it('a refund Stripe refuses at once leaves the booking as it was and says why', async () => {
    const shop1 = await shop();
    const paid = await booked(shop1);
    const mailed = (await mails(shop1.tenant.id)).length;
    shop1.stripe.refuseRefund = 'Charge ch_1 has been disputed';

    const response = await cancel(shop1.owner.browser, paid.id);

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      error: { code: 'CONFLICT', message: 'Charge ch_1 has been disputed' },
    });
    const after = await row(paid.id);
    expect(after.status).toBe('CONFIRMED');
    expect(after.payment?.status).toBe('PAID');
    expect(after.slot.booked).toBe(2);
    expect(await mails(shop1.tenant.id)).toHaveLength(mailed);

    // Asked again once Stripe would allow it, with a key Stripe has not answered before.
    shop1.stripe.refuseRefund = undefined;
    expect((await cancel(shop1.owner.browser, paid.id)).statusCode).toBe(200);
    expect((await row(paid.id)).payment?.status).toBe('REFUNDED');
  });

  it('Stripe down while cancelling a paid booking: 503 and nothing changed', async () => {
    const shop1 = await shop();
    const paid = await booked(shop1);
    shop1.stripe.down = true;

    const response = await cancel(shop1.owner.browser, paid.id);

    expect(response.statusCode).toBe(503);
    const after = await row(paid.id);
    expect(after.status).toBe('CONFIRMED');
    expect(after.payment?.status).toBe('PAID');
    expect(after.slot.booked).toBe(2);
    shop1.stripe.down = false;
    expect((await cancel(shop1.owner.browser, paid.id)).statusCode).toBe(200);
    expect(shop1.stripe.refunds.size).toBe(1);
  });

  it('cancelling a booking awaiting payment expires its session and releases its places', async () => {
    const shop1 = await shop();
    const waiting = await booked(shop1, false);

    const response = await cancel(shop1.owner.browser, waiting.id);

    expect(response.statusCode, response.body).toBe(200);
    expect(shop1.stripe.sessions.get(waiting.sessionId)?.status).toBe('expired');
    const after = await row(waiting.id);
    expect(after.status).toBe('CANCELLED');
    expect(after.payment?.status).toBe('EXPIRED');
    expect(after.slot.booked).toBe(0);
    expect(shop1.stripe.refunds.size).toBe(0);
  });

  it('Stripe down while cancelling a booking awaiting payment: 503 and nothing changed', async () => {
    const shop1 = await shop();
    const waiting = await booked(shop1, false);
    shop1.stripe.down = true;

    expect((await cancel(shop1.owner.browser, waiting.id)).statusCode).toBe(503);

    const after = await row(waiting.id);
    expect(after.status).toBe('AWAITING_PAYMENT');
    expect(after.slot.booked).toBe(2);
  });

  it('cancelled at the moment it is paid: confirmed, then refunded and cancelled', async () => {
    const shop1 = await shop();
    const waiting = await booked(shop1, false);
    shop1.stripe.beforeExpire = (session) => {
      if (session.id === waiting.sessionId) shop1.stripe.pay(session.id);
    };

    const response = await cancel(shop1.owner.browser, waiting.id);

    expect(response.statusCode, response.body).toBe(200);
    const after = await row(waiting.id);
    expect(after.status).toBe('CANCELLED');
    expect(after.payment?.status).toBe('REFUNDED');
    expect(after.slot.booked).toBe(0);
    expect(shop1.stripe.refunds.size).toBe(1);
    expect((await mails(shop1.tenant.id)).map(({ subject }) => subject)).toEqual([
      `Your booking is confirmed ${waiting.reference}`,
      `New paid booking ${waiting.reference}`,
      `Your booking was cancelled ${waiting.reference}`,
    ]);
  });

  it('a booking awaiting payment cannot be confirmed by hand', async () => {
    const shop1 = await shop();
    const waiting = await booked(shop1, false);

    const response = await shop1.owner.browser.send('PATCH', `/api/tenant/bookings/${waiting.id}`, {
      status: 'CONFIRMED',
    });

    expect(response.statusCode).toBe(409);
    expect((await row(waiting.id)).status).toBe('AWAITING_PAYMENT');
  });
});

describe('refunds that fail', () => {
  it('a refund failing later shows on the booking and the business is mailed', async () => {
    const shop1 = await shop();
    const paid = await booked(shop1);
    await cancel(shop1.owner.browser, paid.id);
    const refundId = (await row(paid.id)).payment?.refundId ?? '';

    expect((await webhook(shop1.app, refundFailedLater(shop1, refundId, 'succeeded'))).statusCode).toBe(200);
    expect((await row(paid.id)).payment?.status).toBe('REFUNDED');
    expect((await webhook(shop1.app, refundFailedLater(shop1, refundId))).statusCode).toBe(200);

    expect((await shown(shop1.owner.browser, paid.id)).payment).toEqual({
      status: 'REFUND_FAILED',
      amountCents: 10_000,
      currency: 'USD',
      refundFailure: 'expired_or_canceled_card',
    });
    expect((await mails(shop1.tenant.id)).at(-1)).toMatchObject({
      toEmail: shop1.tenant.contactEmail,
      subject: `A refund failed for booking ${paid.reference}`,
    });
    expect(await audits(shop1.tenant.id, 'payment.refund_failed')).toHaveLength(1);
  });

  it('trying the refund again succeeds once, with a new idempotency key', async () => {
    const shop1 = await shop();
    const paid = await booked(shop1);
    await cancel(shop1.owner.browser, paid.id);
    const first = (await row(paid.id)).payment?.refundId ?? '';
    await webhook(shop1.app, refundFailedLater(shop1, first));
    shop1.stripe.refuseRefund = 'Charge ch_1 has been disputed';

    const refused = await retry(shop1.staff.browser, paid.id);

    expect(refused.statusCode).toBe(409);
    expect((await row(paid.id)).payment).toMatchObject({
      status: 'REFUND_FAILED',
      refundFailure: 'Charge ch_1 has been disputed',
    });
    shop1.stripe.refuseRefund = undefined;

    const response = await retry(shop1.staff.browser, paid.id);

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json<{ booking: BookingDto }>().booking.payment).toMatchObject({
      status: 'REFUNDED',
      refundFailure: null,
    });
    const keys = [...shop1.stripe.refunds.values()].map(({ key }) => key);
    expect(new Set(keys).size).toBe(2);
    expect((await row(paid.id)).payment?.refundId).not.toBe(first);
    expect((await retry(shop1.staff.browser, paid.id)).statusCode).toBe(409);
    expect(shop1.stripe.refunds.size).toBe(2);
    expect(await audits(shop1.tenant.id, 'payment.refund_retried')).toHaveLength(2);
  });

  it("another business's booking cannot be refunded", async () => {
    const mine = await shop();
    const theirs = await shop();
    const paid = await booked(theirs);
    await cancel(theirs.owner.browser, paid.id);
    await webhook(theirs.app, refundFailedLater(theirs, (await row(paid.id)).payment?.refundId ?? ''));

    expect((await retry(mine.owner.browser, paid.id)).statusCode).toBe(404);
    expect((await cancel(mine.owner.browser, paid.id)).statusCode).toBe(404);
    // An event about their refund, under my account, changes nothing either.
    const refundId = (await row(paid.id)).payment?.refundId ?? '';
    await prisma.payment.update({ where: { id: paid.payment?.id }, data: { status: 'REFUNDED', refundFailure: null } });
    expect((await webhook(mine.app, refundFailedLater(mine, refundId))).statusCode).toBe(200);
    expect((await row(paid.id)).payment?.status).toBe('REFUNDED');
    expect(mine.stripe.calls.filter((call) => call === 'refund')).toEqual([]);
  });
});
