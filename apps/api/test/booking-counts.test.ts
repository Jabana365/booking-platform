import type { BookingCountsDto, BookingDto, BookingStatus } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrisma } from '../src/plugins/prisma.js';
import { createBooking, createPackage } from './factories.js';
import { business, client, signedIn, startApp } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const url = '/api/tenant/booking-counts';

// A business with one departure that has started and one still to come.
async function twoDepartures(app: FastifyInstance) {
  const members = await business(app, prisma);
  const tenantId = members.tenant.id;
  const pkg = await createPackage(prisma, tenantId);
  const at = (startsAt: string) =>
    prisma.slot.create({
      data: { tenantId, packageId: pkg.id, startsAt: new Date(startsAt), capacity: 50, booked: 20 },
    });
  const past = await at('2020-01-01T09:00:00Z');
  const future = await at('2030-01-01T09:00:00Z');
  const book = (slotId: string, status: BookingStatus) =>
    createBooking(prisma, tenantId, slotId, { status });
  const counts = async () =>
    (await members.staff.browser.get(url)).json<{ counts: BookingCountsDto }>().counts;
  return { ...members, past, future, book, counts };
}

describe('what is waiting for a business', () => {
  it('counts bookings to confirm and started ones to complete', async () => {
    const { past, future, book, counts, staff } = await twoDepartures(await startApp());
    const waiting = await book(future.id, 'PENDING');
    await book(past.id, 'PENDING');
    const toComplete = await book(past.id, 'CONFIRMED');
    await book(future.id, 'CONFIRMED');
    await book(past.id, 'CANCELLED');
    await book(past.id, 'COMPLETED');

    expect(await counts()).toEqual({ pending: 2, toComplete: 1 });

    const move = (id: string, status: BookingStatus) =>
      staff.browser.send('PATCH', `/api/tenant/bookings/${id}`, { status });
    expect((await move(waiting.id, 'CONFIRMED')).statusCode).toBe(200);
    expect((await move(toComplete.id, 'COMPLETED')).statusCode).toBe(200);

    expect(await counts()).toEqual({ pending: 1, toComplete: 0 });
  });

  it('lists exactly the bookings it counts as ready to complete', async () => {
    const { past, future, book, counts, owner } = await twoDepartures(await startApp());
    const ready = [
      await book(past.id, 'CONFIRMED'),
      await book(past.id, 'CONFIRMED'),
      await book(past.id, 'CONFIRMED'),
    ];
    await book(future.id, 'CONFIRMED');
    await book(past.id, 'PENDING');

    const seen: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const query = `status=CONFIRMED&started=true&limit=2${cursor && `&cursor=${cursor}`}`;
      const page: { bookings: BookingDto[]; nextCursor: string | null } = (
        await owner.browser.get(`/api/tenant/bookings?${query}`)
      ).json();
      seen.push(...page.bookings.map(({ id }) => id));
      cursor = page.nextCursor;
    }

    expect(seen.toSorted()).toEqual(ready.map(({ id }) => id).toSorted());
    expect((await counts()).toComplete).toBe(ready.length);
    const started = await owner.browser.get('/api/tenant/bookings?started=true');
    expect(started.json<{ bookings: BookingDto[] }>().bookings).toHaveLength(4);
  });

  it("counts nothing of another business's", async () => {
    const app = await startApp();
    const a = await twoDepartures(app);
    const b = await twoDepartures(app);
    await a.book(a.past.id, 'PENDING');
    await a.book(a.past.id, 'CONFIRMED');

    expect(await b.counts()).toEqual({ pending: 0, toComplete: 0 });
  });

  it('is for members of a business, and takes no question', async () => {
    const app = await startApp();
    const { owner, staff } = await business(app, prisma);
    const admin = await signedIn(app, prisma, 'SUPER_ADMIN', null);

    expect((await owner.browser.get(url)).statusCode).toBe(200);
    expect((await staff.browser.get(url)).statusCode).toBe(200);
    expect((await client(app).get(url)).statusCode).toBe(401);
    expect((await admin.browser.get(url)).statusCode).toBe(403);
    expect((await staff.browser.get(`${url}?tenantId=x`)).statusCode).toBe(400);
  });
});
