import { randomUUID } from 'node:crypto';
import type { AvailabilityDto } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { monthOf } from '../src/modules/slots/zone.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createPackage, createTenant } from './factories.js';
import { startApp } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

// A business with a published tour, and a way to give it dates of ten places.
async function shop(app: FastifyInstance, timezone = 'UTC') {
  const created = await createTenant(prisma);
  const tenant = await prisma.tenant.update({ where: { id: created.id }, data: { timezone } });
  const pkg = await createPackage(prisma, tenant.id, 'safari', true);
  const date = (startsAt: string, booked = 0) =>
    prisma.slot.create({
      data: {
        tenantId: tenant.id,
        packageId: pkg.id,
        startsAt: new Date(startsAt),
        capacity: 10,
        booked,
      },
    });
  const url = `/api/t/${tenant.slug}/packages/safari/availability`;
  const month = async (query = '') => {
    const response = await app.inject({ url: `${url}${query}` });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<AvailabilityDto>();
  };
  return { tenant, pkg, date, url, month };
}

const ids = ({ slots }: AvailabilityDto) => slots.map(({ id }) => id);

describe('a month of availability', () => {
  it("shows the month's dates in order, with places left and nothing more", async () => {
    const { date, month } = await shop(await startApp());
    const later = await date('2030-03-20T09:00:00Z', 4);
    const sooner = await date('2030-03-05T09:00:00Z', 10);
    await date('2030-04-01T00:00:00Z');
    await date('2030-05-09T09:00:00Z');

    const march = await month('?month=2030-03');

    expect(march).toEqual({
      month: '2030-03',
      firstMonth: '2030-03',
      lastMonth: '2030-05',
      slots: [
        { id: sooner.id, startsAt: '2030-03-05T09:00:00.000Z', remaining: 0 },
        { id: later.id, startsAt: '2030-03-20T09:00:00.000Z', remaining: 6 },
      ],
    });
  });

  it('opens on the first month with a place left', async () => {
    const { date, month } = await shop(await startApp());
    await date('2030-03-05T09:00:00Z', 10);
    const open = await date('2030-06-05T09:00:00Z', 9);

    const page = await month();

    expect(page).toMatchObject({ month: '2030-06', firstMonth: '2030-03', lastMonth: '2030-06' });
    expect(ids(page)).toEqual([open.id]);
  });

  it('opens on the first month with dates when all are sold out', async () => {
    const { date, month } = await shop(await startApp());
    await date('2030-03-05T09:00:00Z', 10);
    await date('2030-06-05T09:00:00Z', 10);

    expect((await month()).month).toBe('2030-03');
  });

  it('leaves out what has passed, and shows this month when nothing is to come', async () => {
    const { date, month } = await shop(await startApp(), 'Pacific/Auckland');
    await date('2020-01-01T09:00:00Z');

    const now = monthOf(new Date(), 'Pacific/Auckland');
    expect(await month()).toEqual({ month: now, firstMonth: null, lastMonth: null, slots: [] });
    expect((await month('?month=2020-01')).slots).toEqual([]);
  });

  it('says where the dates are when asked for a month without any', async () => {
    const { date, month } = await shop(await startApp());
    await date('2030-03-05T09:00:00Z');

    expect(await month('?month=2030-04')).toEqual({
      month: '2030-04',
      firstMonth: '2030-03',
      lastMonth: '2030-03',
      slots: [],
    });
  });

  it("goes by the business's own calendar", async () => {
    const { date, month } = await shop(await startApp(), 'Pacific/Auckland');
    const lastOfDecember = await date('2029-12-31T10:59:00Z');
    const firstOfJanuary = await date('2029-12-31T11:00:00Z');

    expect(ids(await month('?month=2029-12'))).toEqual([lastOfDecember.id]);
    expect(ids(await month('?month=2030-01'))).toEqual([firstOfJanuary.id]);
    expect(await month()).toMatchObject({ firstMonth: '2029-12', lastMonth: '2030-01' });
  });

  it('answers hidden, unknown and foreign tours as not there', async () => {
    // The changes here are made behind the app's back, which the cache is not told of.
    const app = await startApp({ CATALOG_CACHE_TTL_SECONDS: '0' });
    const { tenant, pkg, url } = await shop(app);
    const other = await createTenant(prisma);
    const noPackage = { error: { code: 'NOT_FOUND', message: 'Package not found' } };
    const noBusiness = { error: { code: 'NOT_FOUND', message: 'Business not found' } };
    const of = async (slug: string, tour: string) => {
      const response = await app.inject({ url: `/api/t/${slug}/packages/${tour}/availability` });
      expect(response.statusCode).toBe(404);
      return response.json<unknown>();
    };

    expect(await of(tenant.slug, 'nothing')).toEqual(noPackage);
    expect(await of(other.slug, 'safari')).toEqual(noPackage);
    expect(await of(`t-${randomUUID()}`.slice(0, 40), 'safari')).toEqual(noBusiness);
    await prisma.package.update({ where: { id: pkg.id }, data: { isPublished: false } });
    expect(await of(tenant.slug, 'safari')).toEqual(noPackage);
    await prisma.tenant.update({ where: { id: tenant.id }, data: { status: 'SUSPENDED' } });
    expect((await app.inject({ url })).json()).toEqual(noBusiness);
  });

  it.each(['?month=2030-13', '?month=march', '?month=1999-01', '?x=1'])(
    'refuses %s',
    async (query) => {
      const app = await startApp();
      const { url } = await shop(app);

      expect((await app.inject({ url: `${url}${query}` })).statusCode).toBe(400);
    },
  );
});
