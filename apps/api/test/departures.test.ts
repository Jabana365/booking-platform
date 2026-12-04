import type { DepartureListDto } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { localDate } from '../src/modules/slots/zone.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createBooking, createPackage } from './factories.js';
import { business, client, signedIn, startApp } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const url = '/api/tenant/departures';

// A business in the given zone, with a way to give it departures.
async function operator(app: FastifyInstance, timezone = 'UTC') {
  const members = await business(app, prisma);
  const tenantId = members.tenant.id;
  await prisma.tenant.update({ where: { id: tenantId }, data: { timezone } });
  const pkg = await createPackage(prisma, tenantId);
  const departure = (startsAt: string | Date, packageId = pkg.id, booked = 0) =>
    prisma.slot.create({
      data: { tenantId, packageId, startsAt: new Date(startsAt), capacity: 10, booked },
    });
  const list = async (query = '') => {
    const response = await members.staff.browser.get(`${url}${query}`);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<DepartureListDto>();
  };
  return { ...members, tenantId, pkg, departure, list };
}

const ids = (page: DepartureListDto) => page.departures.map(({ slot }) => slot.id);

describe('departures by day', () => {
  it('lists each departure in the range with who is coming', async () => {
    const { departure, list, tenantId, pkg } = await operator(await startApp());
    const later = await departure('2030-05-02T09:00:00Z', pkg.id, 3);
    const first = await departure('2030-05-01T09:00:00Z');
    const empty = await departure('2030-05-03T09:00:00Z');
    await departure('2030-05-08T09:00:00Z');
    const early = await createBooking(prisma, tenantId, later.id, {
      partySize: 2,
      createdAt: new Date('2030-04-01T00:00:00Z'),
    });
    const late = await createBooking(prisma, tenantId, later.id, {
      status: 'CONFIRMED',
      createdAt: new Date('2030-04-02T00:00:00Z'),
    });
    await createBooking(prisma, tenantId, later.id, { status: 'CANCELLED' });

    const page = await list('?from=2030-05-01');

    expect(page).toMatchObject({ timezone: 'UTC', from: '2030-05-01', nextCursor: null });
    expect(ids(page)).toEqual([first.id, later.id, empty.id]);
    expect(page.departures[1]).toMatchObject({
      date: '2030-05-02',
      slot: {
        id: later.id,
        packageId: pkg.id,
        packageTitle: 'Desert tour',
        startsAt: '2030-05-02T09:00:00.000Z',
        capacity: 10,
        booked: 3,
      },
    });
    expect(page.departures[1]?.bookings.map(({ id }) => id)).toEqual([early.id, late.id]);
    expect(page.departures[1]?.bookings[0]).toMatchObject({
      customerName: 'Test Customer',
      partySize: 2,
      status: 'PENDING',
    });
    expect(page.departures[2]?.bookings).toEqual([]);
  });

  it("goes by the business's own calendar", async () => {
    const { departure, list } = await operator(await startApp(), 'Pacific/Auckland');
    const lateEvening = await departure('2030-01-01T10:30:00Z'); // 23:30 on 1 January there

    const sameDay = await list('?from=2030-01-01&days=1');
    const nextDay = await list('?from=2030-01-02&days=1');

    expect(sameDay.departures.map(({ date, slot }) => [date, slot.id])).toEqual([
      ['2030-01-01', lateEvening.id],
    ]);
    expect(nextDay.departures).toEqual([]);
  });

  it('keeps to a day that the clocks shorten', async () => {
    const { departure, list } = await operator(await startApp(), 'Europe/Lisbon');
    const first = await departure('2027-03-28T00:00:00Z');
    const last = await departure('2027-03-28T22:59:00Z');
    await departure('2027-03-28T23:00:00Z');

    const page = await list('?from=2027-03-28&days=1');

    expect(ids(page)).toEqual([first.id, last.id]);
    expect(page.departures.map(({ date }) => date)).toEqual(['2027-03-28', '2027-03-28']);
  });

  it('starts today unless told otherwise', async () => {
    const zone = 'Pacific/Auckland';
    const { departure, list } = await operator(await startApp(), zone);
    const now = await departure(new Date());

    const page = await list();

    expect(page.today).toBe(localDate(new Date(), zone));
    expect(page.from).toBe(page.today);
    expect(ids(page)).toContain(now.id);
  });

  it('pages without repeating, skipping or splitting departures that start together', async () => {
    const { departure, list, tenantId } = await operator(await startApp());
    const together = '2030-06-02T09:00:00Z';
    const slots = [await departure('2030-06-01T09:00:00Z')];
    for (let i = 0; i < 3; i += 1) {
      slots.push(await departure(together, (await createPackage(prisma, tenantId)).id));
    }
    slots.push(await departure('2030-06-03T09:00:00Z'));
    for (const slot of slots) {
      await createBooking(prisma, tenantId, slot.id);
      await createBooking(prisma, tenantId, slot.id);
    }

    const seen: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page: DepartureListDto = await list(
        `?from=2030-06-01&limit=2${cursor && `&cursor=${cursor}`}`,
      );
      expect(page.departures.every(({ bookings }) => bookings.length === 2)).toBe(true);
      seen.push(...ids(page));
      cursor = page.nextCursor;
    }

    expect(seen).toHaveLength(slots.length);
    expect(new Set(seen)).toEqual(new Set(slots.map(({ id }) => id)));
  });

  it("never shows or accepts another business's departures", async () => {
    const app = await startApp();
    const a = await operator(app);
    const b = await operator(app);
    const theirs = await a.departure('2030-07-01T09:00:00Z');
    await createBooking(prisma, a.tenantId, theirs.id);

    expect((await b.list('?from=2030-07-01')).departures).toEqual([]);
    const response = await b.staff.browser.get(`${url}?from=2030-07-01&cursor=${theirs.id}`);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: { code: 'BAD_REQUEST', message: 'Unknown cursor' } });
  });

  it('is for members of a business, and takes only known questions', async () => {
    const app = await startApp();
    const { owner, staff } = await business(app, prisma);
    const admin = await signedIn(app, prisma, 'SUPER_ADMIN', null);

    expect((await owner.browser.get(url)).statusCode).toBe(200);
    expect((await client(app).get(url)).statusCode).toBe(401);
    expect((await admin.browser.get(url)).statusCode).toBe(403);
    for (const query of ['?tenantId=x', '?days=15', '?from=tomorrow', '?cursor=1']) {
      expect((await staff.browser.get(`${url}${query}`)).statusCode, query).toBe(400);
    }
  });
});
