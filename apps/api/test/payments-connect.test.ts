import type { StorefrontDto, StripeConnectionDto } from '@booking/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrisma } from '../src/plugins/prisma.js';
import { fakePayments } from './fake-payments.js';
import { business, startApp } from './helpers.js';
import { testDatabaseUrl, testStripe } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

async function connected() {
  const stripe = fakePayments();
  const app = await startApp(testStripe, stripe.payments);
  return { stripe, app, ...(await business(app, prisma)) };
}

const connection = async (browser: Awaited<ReturnType<typeof business>>['owner']['browser']) =>
  (await browser.get('/api/tenant/stripe')).json<{ stripe: StripeConnectionDto }>().stripe;

describe('connecting Stripe', () => {
  it('an owner connects: one account, an onboarding link, audited', async () => {
    const { stripe, tenant, owner } = await connected();
    expect(await connection(owner.browser)).toEqual({ connected: false, chargesEnabled: false });

    const response = await owner.browser.send('POST', '/api/tenant/stripe/connect');

    expect(response.statusCode, response.body).toBe(200);
    const [accountId] = [...stripe.accounts.keys()];
    expect(response.json<{ url: string }>().url).toContain(`/onboarding/${accountId}`);
    expect(response.json<{ url: string }>().url).toContain(
      encodeURIComponent('/dashboard/settings?stripe=return'),
    );
    expect(stripe.accounts.get(accountId ?? '')?.email).toBe(tenant.contactEmail);
    expect(await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } })).toMatchObject({
      stripeAccountId: accountId,
      chargesEnabled: false,
    });
    expect(await connection(owner.browser)).toEqual({ connected: true, chargesEnabled: false });
    expect(
      await prisma.auditLog.findMany({ where: { tenantId: tenant.id, action: 'stripe.connected' } }),
    ).toMatchObject([{ entityType: 'Tenant', entityId: tenant.id }]);
  });

  it('connecting twice reuses the account', async () => {
    const { stripe, owner } = await connected();
    await owner.browser.send('POST', '/api/tenant/stripe/connect');
    const again = await owner.browser.send('POST', '/api/tenant/stripe/connect');
    expect(again.statusCode).toBe(200);
    expect(stripe.accounts.size).toBe(1);
  });

  it('staff cannot connect or read the connection', async () => {
    const { stripe, staff } = await connected();
    expect((await staff.browser.send('POST', '/api/tenant/stripe/connect')).statusCode).toBe(403);
    expect((await staff.browser.get('/api/tenant/stripe')).statusCode).toBe(403);
    expect((await staff.browser.send('POST', '/api/tenant/stripe/refresh')).statusCode).toBe(403);
    expect(stripe.calls).toEqual([]);
  });

  it('refresh reads Stripe and the storefront then pays online', async () => {
    const { stripe, app, tenant, owner } = await connected();
    await owner.browser.send('POST', '/api/tenant/stripe/connect');
    const storefront = async () =>
      (await app.inject({ url: `/api/t/${tenant.slug}` })).json<{ storefront: StorefrontDto }>()
        .storefront.paysOnline;
    expect(await storefront()).toBe(false);
    stripe.enable([...stripe.accounts.keys()][0] ?? '');

    const refreshed = await owner.browser.send('POST', '/api/tenant/stripe/refresh');

    expect(refreshed.json<{ stripe: StripeConnectionDto }>().stripe).toEqual({
      connected: true,
      chargesEnabled: true,
    });
    expect(await storefront()).toBe(true);
    expect(
      await prisma.auditLog.findMany({ where: { tenantId: tenant.id, action: 'stripe.charges_changed' } }),
    ).toMatchObject([{ metadata: { chargesEnabled: true } }]);
    await owner.browser.send('POST', '/api/tenant/stripe/refresh');
    expect(
      await prisma.auditLog.count({ where: { tenantId: tenant.id, action: 'stripe.charges_changed' } }),
    ).toBe(1);
  });

  it('refresh before connecting says there is nothing connected', async () => {
    const { stripe, owner } = await connected();
    const response = await owner.browser.send('POST', '/api/tenant/stripe/refresh');
    expect(response.json<{ stripe: StripeConnectionDto }>().stripe).toEqual({
      connected: false,
      chargesEnabled: false,
    });
    expect(stripe.calls).toEqual([]);
  });

  it('without Stripe settings the routes answer 503 and the storefront does not pay online', async () => {
    const app = await startApp();
    const { tenant, owner } = await business(app, prisma);
    await prisma.tenant.update({
      where: { id: tenant.id },
      data: { stripeAccountId: `acct_${tenant.id.replaceAll('-', '')}`, chargesEnabled: true },
    });

    for (const [method, url] of [
      ['GET', '/api/tenant/stripe'],
      ['POST', '/api/tenant/stripe/connect'],
      ['POST', '/api/tenant/stripe/refresh'],
    ] as const) {
      const response = await (method === 'GET' ? owner.browser.get(url) : owner.browser.send(method, url));
      expect(response.statusCode, url).toBe(503);
      expect(response.json()).toEqual({
        error: { code: 'UNAVAILABLE', message: 'Payments are not set up' },
      });
    }
    const shown = (await app.inject({ url: `/api/t/${tenant.slug}` })).json<{ storefront: StorefrontDto }>();
    expect(shown.storefront.paysOnline).toBe(false);
  });
});
