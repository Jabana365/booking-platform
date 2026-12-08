import { randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrisma } from '../src/plugins/prisma.js';
import { createTenant } from './factories.js';
import { fakePayments, signedEvent } from './fake-payments.js';
import { startApp } from './helpers.js';
import { testDatabaseUrl, testStripe } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const post = (
  app: FastifyInstance,
  { body, signature }: { body: string; signature?: string },
  remoteAddress?: string,
) =>
  app.inject({
    method: 'POST',
    url: '/api/stripe/webhook',
    payload: body,
    ...(remoteAddress !== undefined && { remoteAddress }),
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(signature !== undefined && { 'stripe-signature': signature }),
    },
  });

async function withAccount() {
  const tenant = await createTenant(prisma);
  const accountId = `acct_${tenant.id.replaceAll('-', '')}`;
  await prisma.tenant.update({ where: { id: tenant.id }, data: { stripeAccountId: accountId } });
  return { tenant, accountId };
}

const accountUpdated = (accountId: string, chargesEnabled = true, id?: string) =>
  signedEvent({
    id,
    type: 'account.updated',
    account: accountId,
    object: { id: accountId, object: 'account', charges_enabled: chargesEnabled },
  });

const charges = async (tenantId: string) =>
  (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).chargesEnabled;

describe('the Stripe webhook', () => {
  it('a bad or missing signature is refused before anything changes', async () => {
    const app = await startApp(testStripe, fakePayments().payments);
    const { tenant, accountId } = await withAccount();
    const event = accountUpdated(accountId);

    for (const signature of [undefined, 't=1,v1=00', `${event.signature}0`]) {
      const response = await post(app, { body: event.body, signature });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: { code: 'BAD_REQUEST', message: 'Bad signature' } });
    }
    const altered = await post(app, { body: event.body.replace('true', 'false '), signature: event.signature });
    expect(altered.statusCode).toBe(400);
    expect(await charges(tenant.id)).toBe(false);
    expect(await prisma.stripeEvent.count({ where: { account: accountId } })).toBe(0);
  });

  it('account.updated enables charges for that business only', async () => {
    const app = await startApp(testStripe, fakePayments().payments);
    const mine = await withAccount();
    const other = await withAccount();

    const response = await post(app, accountUpdated(mine.accountId));

    expect(response.statusCode, response.body).toBe(200);
    expect(await charges(mine.tenant.id)).toBe(true);
    expect(await charges(other.tenant.id)).toBe(false);
    expect(
      await prisma.auditLog.findMany({ where: { tenantId: mine.tenant.id, action: 'stripe.charges_changed' } }),
    ).toMatchObject([{ actorUserId: null, metadata: { chargesEnabled: true } }]);
  });

  it('the same event twice changes nothing the second time', async () => {
    const app = await startApp(testStripe, fakePayments().payments);
    const { tenant, accountId } = await withAccount();
    const id = `evt_${tenant.id.replaceAll('-', '')}`;
    expect((await post(app, accountUpdated(accountId, true, id))).statusCode).toBe(200);
    // Charges were turned off meanwhile; the old event sent again must not turn them back on.
    await prisma.tenant.update({ where: { id: tenant.id }, data: { chargesEnabled: false } });

    expect((await post(app, accountUpdated(accountId, true, id))).statusCode).toBe(200);

    expect(await charges(tenant.id)).toBe(false);
    expect(await prisma.stripeEvent.count({ where: { id } })).toBe(1);
  });

  it('an event for an unknown account is answered 200 and changes nothing', async () => {
    const app = await startApp(testStripe, fakePayments().payments);
    const { tenant } = await withAccount();
    const response = await post(app, accountUpdated('acct_nobodyknowsthisone'));
    expect(response.statusCode).toBe(200);
    expect(await charges(tenant.id)).toBe(false);
  });

  it('an event of a kind not handled is answered 200', async () => {
    const app = await startApp(testStripe, fakePayments().payments);
    const { accountId } = await withAccount();
    const event = signedEvent({ type: 'payout.paid', account: accountId, object: { id: 'po_1' } });
    expect((await post(app, event)).statusCode).toBe(200);
  });

  it('Stripe is counted apart from visitors, generously, and still counted', async () => {
    const app = await startApp({ ...testStripe, RATE_LIMIT_IP_PER_MIN: '1' }, fakePayments().payments);
    const { accountId } = await withAccount();
    for (let n = 0; n < 5; n += 1) {
      expect((await post(app, accountUpdated(accountId))).statusCode).toBe(200);
    }
    // Unsigned, so each is refused as cheaply as it can be, until the address has sent too many.
    // An address of its own, so that the other tests' count is left alone.
    const address = `198.51.100.${randomInt(1, 255)}`;
    const statuses = new Set<number>();
    for (let n = 0; n < 600; n += 1) {
      const unsigned = { body: '{}', signature: 't=1,v1=00' };
      statuses.add((await post(app, unsigned, address)).statusCode);
    }
    expect([...statuses].sort()).toEqual([400, 429]);
  });

  it('the webhook needs no CSRF token or origin', async () => {
    const app = await startApp(testStripe, fakePayments().payments);
    const { accountId } = await withAccount();
    const event = accountUpdated(accountId);
    const response = await app.inject({
      method: 'POST',
      url: '/api/stripe/webhook',
      payload: event.body,
      headers: { 'content-type': 'application/json', 'stripe-signature': event.signature, origin: 'https://evil.example' },
    });
    expect(response.statusCode).toBe(200);
  });

  it('without Stripe settings the webhook answers 503', async () => {
    const app = await startApp();
    const { accountId } = await withAccount();
    expect((await post(app, accountUpdated(accountId))).statusCode).toBe(503);
  });
});
