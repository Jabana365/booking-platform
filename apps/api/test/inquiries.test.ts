import { randomUUID } from 'node:crypto';
import type { InquiryDto } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrisma } from '../src/plugins/prisma.js';
import { createPackage, createTenant } from './factories.js';
import { business, client, startApp, whileUncommitted } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const url = '/api/tenant/inquiries';
const publicUrl = (slug: string) => `/api/t/${slug}/inquiries`;
const notFound = { error: { code: 'NOT_FOUND', message: 'Inquiry not found' } };

function question() {
  return {
    name: 'Amal Traveller',
    email: `amal-${randomUUID()}@example.com`,
    phone: '+971 50 123 4567',
    message: 'Is lunch included?\nWe are vegetarian.',
  };
}

const ask = (app: FastifyInstance, slug: string, body: object) =>
  client(app).send('POST', publicUrl(slug), body);

const inquiriesOf = (tenantId: string) =>
  prisma.inquiry.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } });
const auditOf = (tenantId: string) =>
  prisma.auditLog.findMany({ where: { tenantId, entityType: 'Inquiry' }, orderBy: { id: 'asc' } });

const stored = (tenantId: string, createdAt?: Date) =>
  prisma.inquiry.create({
    data: { tenantId, name: 'N', email: 'n@example.com', message: 'M', createdAt },
  });

describe('asking a business', () => {
  it('takes a general and a package inquiry, audited without the customer', async () => {
    const app = await startApp();
    const tenant = await createTenant(prisma);
    const pkg = await createPackage(prisma, tenant.id, 'safari', true);
    const general = question();

    const first = await ask(app, tenant.slug, general);
    const second = await ask(app, tenant.slug, { ...question(), packageSlug: 'safari' });

    expect(first.statusCode).toBe(201);
    expect(first.json()).toEqual({ received: true });
    expect(second.statusCode).toBe(201);
    expect(await inquiriesOf(tenant.id)).toMatchObject([
      { ...general, packageId: null, status: 'NEW' },
      { packageId: pkg.id, status: 'NEW' },
    ]);
    const audit = await auditOf(tenant.id);
    expect(audit).toMatchObject([
      { action: 'inquiry.created', actorUserId: null },
      { action: 'inquiry.created', actorUserId: null },
    ]);
    for (const secret of [general.name, general.email, general.phone, 'vegetarian']) {
      expect(JSON.stringify(audit)).not.toContain(secret);
    }
  });

  it("refuses another business's package and an unpublished one", async () => {
    const app = await startApp();
    const mine = await createTenant(prisma);
    const theirs = await createTenant(prisma);
    await createPackage(prisma, theirs.id, 'theirs', true);
    await createPackage(prisma, mine.id, 'draft');

    for (const packageSlug of ['theirs', 'draft', 'nothing-here']) {
      const response = await ask(app, mine.slug, { ...question(), packageSlug });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: { message: 'Package not found' } });
    }
    expect(await inquiriesOf(mine.id)).toEqual([]);
    expect(await inquiriesOf(theirs.id)).toEqual([]);
  });

  it('refuses a suspended business and unknown keys', async () => {
    const app = await startApp();
    const tenant = await createTenant(prisma);
    const extra = await ask(app, tenant.slug, { ...question(), status: 'CLOSED' });
    await prisma.tenant.update({ where: { id: tenant.id }, data: { status: 'SUSPENDED' } });
    const suspended = await ask(app, tenant.slug, question());

    expect(extra.statusCode).toBe(400);
    expect(suspended.statusCode).toBe(404);
    expect(await inquiriesOf(tenant.id)).toEqual([]);
  });
});

describe('handling inquiries', () => {
  it('shows one with its package', async () => {
    const app = await startApp();
    const { tenant, staff } = await business(app, prisma);
    const pkg = await createPackage(prisma, tenant.id, 'safari', true);
    const body = question();
    await ask(app, tenant.slug, { ...body, packageSlug: 'safari' });
    const [row] = await inquiriesOf(tenant.id);

    const response = await staff.browser.get(`${url}/${row?.id}`);

    expect(response.json<{ inquiry: InquiryDto }>().inquiry).toEqual({
      ...body,
      id: row?.id,
      status: 'NEW',
      packageId: pkg.id,
      packageTitle: pkg.title,
      createdAt: row?.createdAt.toISOString(),
    });
  });

  it('moves between any statuses and writes nothing for a repeat', async () => {
    const { tenant, staff } = await business(await startApp(), prisma);
    const inquiry = await stored(tenant.id);
    const set = (status: string) => staff.browser.send('PATCH', `${url}/${inquiry.id}`, { status });

    for (const status of ['CLOSED', 'CLOSED', 'NEW', 'IN_PROGRESS']) {
      const response = await set(status);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ inquiry: { status } });
    }

    expect(await auditOf(tenant.id)).toMatchObject([
      { action: 'inquiry.status_changed', metadata: { from: 'NEW', to: 'CLOSED' } },
      { metadata: { from: 'CLOSED', to: 'NEW' } },
      { metadata: { from: 'NEW', to: 'IN_PROGRESS' } },
    ]);
  });

  it('does not silently drop a change made at the same moment as another', async () => {
    const { tenant, owner } = await business(await startApp(), prisma);
    const inquiry = await stored(tenant.id);

    const { response, waited } = await whileUncommitted(
      prisma,
      (tx) => tx.inquiry.update({ where: { id: inquiry.id }, data: { status: 'CLOSED' } }),
      () => owner.browser.send('PATCH', `${url}/${inquiry.id}`, { status: 'IN_PROGRESS' }),
    );

    expect(waited).toBe(true);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      error: { code: 'CONFLICT', message: 'The inquiry was just changed, please try again' },
    });
    expect(await auditOf(tenant.id)).toEqual([]);
  });

  it('filters and pages the list, newest first', async () => {
    const { tenant, owner } = await business(await startApp(), prisma);
    const old = await stored(tenant.id, new Date('2026-01-01T00:00:00Z'));
    const recent = await stored(tenant.id);
    await prisma.inquiry.update({ where: { id: old.id }, data: { status: 'CLOSED' } });

    const first = await owner.browser.get(`${url}?limit=1`);
    expect(first.json()).toMatchObject({ inquiries: [{ id: recent.id }], nextCursor: recent.id });
    const second = await owner.browser.get(`${url}?limit=1&cursor=${recent.id}`);
    expect(second.json()).toMatchObject({ inquiries: [{ id: old.id }], nextCursor: null });
    const closed = await owner.browser.get(`${url}?status=CLOSED`);
    expect(closed.json()).toMatchObject({ inquiries: [{ id: old.id }], nextCursor: null });
  });

  it("keeps another business's inquiries out of reach", async () => {
    const app = await startApp();
    const a = await business(app, prisma);
    const b = await business(app, prisma);
    const inquiry = await stored(a.tenant.id);

    expect((await b.owner.browser.get(url)).json()).toEqual({ inquiries: [], nextCursor: null });
    for (const response of [
      await b.owner.browser.get(`${url}/${inquiry.id}`),
      await b.owner.browser.send('PATCH', `${url}/${inquiry.id}`, { status: 'CLOSED' }),
    ]) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(notFound);
    }
    expect((await b.owner.browser.get(`${url}?cursor=${inquiry.id}`)).statusCode).toBe(400);
    expect((await client(app).get(url)).statusCode).toBe(401);
    expect(await inquiriesOf(a.tenant.id)).toEqual([inquiry]);
  });
});
