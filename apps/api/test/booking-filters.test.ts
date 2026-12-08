import type { BookingDto } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import type { $Enums } from '../src/generated/prisma/client.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createBooking, createPackage } from './factories.js';
import { business, startApp } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

interface Found {
  bookings: BookingDto[];
  nextCursor: string | null;
}

// A business in Dubai (UTC+4) with two tours, and a way to book them at a chosen moment and read
// its list back through a filter.
async function desk(app: FastifyInstance) {
  const members = await business(app, prisma);
  const tenantId = members.tenant.id;
  await prisma.tenant.update({ where: { id: tenantId }, data: { timezone: 'Asia/Dubai' } });
  const desert = await createPackage(prisma, tenantId);
  const sea = await createPackage(prisma, tenantId);
  let made = 0;

  const book = async (
    tour: { id: string },
    startsAt: string,
    { status, payment }: { status?: $Enums.BookingStatus; payment?: $Enums.PaymentStatus } = {},
  ) => {
    const slot = await prisma.slot.create({
      data: { tenantId, packageId: tour.id, startsAt: new Date(startsAt), capacity: 50 },
    });
    const booking = await createBooking(prisma, tenantId, slot.id, {
      createdAt: new Date(Date.UTC(2029, 0, 1, 0, 0, (made += 1))),
      ...(status && { status }),
    });
    if (payment) {
      await prisma.payment.create({
        data: {
          tenantId,
          bookingId: booking.id,
          stripeAccountId: 'acct_test',
          amountCents: 5000,
          currency: 'USD',
          feeCents: 0,
          status: payment,
          // The table insists on a reason exactly when a refund has failed.
          ...(payment === 'REFUND_FAILED' && { refundFailure: 'insufficient funds' }),
          expiresAt: new Date(startsAt),
        },
      });
    }
    return booking.reference;
  };

  const page = async (query: Record<string, string>, as = members.staff) => {
    const response = await as.browser.get(`/api/tenant/bookings?${new URLSearchParams(query)}`);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<Found>();
  };
  const refs = async (query: Record<string, string>, as = members.staff) =>
    (await page(query, as)).bookings.map(({ reference }) => reference).toSorted();

  return { ...members, desert, sea, book, page, refs };
}

const sorted = (...references: string[]) => references.toSorted();

describe('bookings by the day they depart', () => {
  it("counts days in the business's own time zone, both ends included", async () => {
    const { desert, book, refs } = await desk(await startApp());
    // 1 January 00:00, 1 January 23:59, 2 January 00:00 and 2 January 01:00 in Dubai.
    const midnight = await book(desert, '2029-12-31T20:00:00Z');
    const lateOn1st = await book(desert, '2030-01-01T19:59:00Z');
    const midnightAfter = await book(desert, '2030-01-01T20:00:00Z');
    const earlyOn2nd = await book(desert, '2030-01-01T21:00:00Z');

    expect(await refs({ from: '2030-01-02' })).toEqual(sorted(midnightAfter, earlyOn2nd));
    expect(await refs({ to: '2030-01-01' })).toEqual(sorted(midnight, lateOn1st));
    expect(await refs({ from: '2030-01-01', to: '2030-01-01' })).toEqual(sorted(midnight, lateOn1st));
    expect(await refs({ from: '2030-01-02', to: '2030-01-02' })).toEqual(
      sorted(midnightAfter, earlyOn2nd),
    );
    expect(await refs({ from: '2030-01-03' })).toEqual([]);
  });

  it('refuses a first day after the last, and a day that does not exist', async () => {
    const { staff } = await desk(await startApp());

    for (const query of ['from=2030-01-03&to=2030-01-02', 'from=2030-02-30', 'to=x']) {
      const response = await staff.browser.get(`/api/tenant/bookings?${query}`);
      expect(response.statusCode, query).toBe(400);
    }
  });
});

describe('bookings by tour', () => {
  it("shows one tour's bookings, and nothing for a tour that is not this business's", async () => {
    const app = await startApp();
    const mine = await desk(app);
    const other = await desk(app);
    const onDesert = await mine.book(mine.desert, '2030-02-01T08:00:00Z');
    await mine.book(mine.sea, '2030-02-01T08:00:00Z');
    const theirs = await other.book(other.desert, '2030-02-01T08:00:00Z');

    expect(await mine.refs({ packageId: mine.desert.id })).toEqual([onDesert]);
    // Another business's tour, and one that does not exist: empty, not an error.
    expect(await mine.refs({ packageId: other.desert.id })).toEqual([]);
    expect(await mine.refs({ packageId: '01900000-0000-7000-8000-000000000000' })).toEqual([]);
    // And the other business sees only its own, with the same filter.
    expect(await other.refs({ packageId: other.desert.id })).toEqual([theirs]);
    expect(await other.refs({ from: '2030-02-01' })).toEqual([theirs]);
  });

  it('keeps the filter on every page', async () => {
    const { desert, sea, book, page } = await desk(await startApp());
    const wanted: string[] = [];
    for (let day = 1; day <= 5; day += 1) {
      wanted.push(await book(desert, `2030-03-0${day}T08:00:00Z`));
      await book(sea, `2030-03-0${day}T09:00:00Z`);
    }

    const seen: string[][] = [];
    let cursor: string | null = null;
    do {
      const found: Found = await page({
        packageId: desert.id,
        limit: '2',
        ...(cursor && { cursor }),
      });
      seen.push(found.bookings.map(({ reference }) => reference));
      cursor = found.nextCursor;
    } while (cursor);

    expect(seen.map((one) => one.length)).toEqual([2, 2, 1]);
    expect(seen.flat().toSorted()).toEqual(wanted.toSorted());
  });
});

describe('bookings by payment', () => {
  it('tells apart paid, waiting, refunded, refunded-then-failed and no payment at all', async () => {
    const { desert, book, refs } = await desk(await startApp());
    const at = '2030-04-01T08:00:00Z';
    const request = await book(desert, at);
    const paid = await book(desert, '2030-04-02T08:00:00Z', {
      status: 'CONFIRMED',
      payment: 'PAID',
    });
    const waiting = await book(desert, '2030-04-03T08:00:00Z', {
      status: 'AWAITING_PAYMENT',
      payment: 'OPEN',
    });
    const refunded = await book(desert, '2030-04-04T08:00:00Z', {
      status: 'CANCELLED',
      payment: 'REFUNDED',
    });
    const stuck = await book(desert, '2030-04-05T08:00:00Z', {
      status: 'CANCELLED',
      payment: 'REFUND_FAILED',
    });
    const expired = await book(desert, '2030-04-06T08:00:00Z', {
      status: 'CANCELLED',
      payment: 'EXPIRED',
    });

    expect(await refs({ payment: 'NONE' })).toEqual([request]);
    expect(await refs({ payment: 'PAID' })).toEqual([paid]);
    expect(await refs({ payment: 'OPEN' })).toEqual([waiting]);
    expect(await refs({ payment: 'REFUNDED' })).toEqual([refunded]);
    expect(await refs({ payment: 'REFUND_FAILED' })).toEqual([stuck]);
    // A payment that ran out is found by its booking's status, and by none of the five.
    expect(await refs({ status: 'CANCELLED' })).toEqual(sorted(refunded, stuck, expired));
    for (const payment of ['NONE', 'PAID', 'OPEN', 'REFUNDED', 'REFUND_FAILED']) {
      expect(await refs({ payment })).not.toContain(expired);
    }
  });
});

describe('filters together', () => {
  it('must all hold, with the status and the started view as well', async () => {
    const { desert, sea, book, refs } = await desk(await startApp());
    const wanted = await book(desert, '2020-06-01T10:00:00Z', { status: 'CONFIRMED', payment: 'PAID' });
    await book(sea, '2020-06-01T10:00:00Z', { status: 'CONFIRMED', payment: 'PAID' });
    await book(desert, '2020-06-02T10:00:00Z', { status: 'CONFIRMED', payment: 'PAID' });
    await book(desert, '2020-06-01T11:00:00Z', { status: 'CONFIRMED' });
    await book(desert, '2020-06-01T12:00:00Z', { status: 'COMPLETED', payment: 'PAID' });
    await book(desert, '2090-06-01T10:00:00Z', { status: 'CONFIRMED', payment: 'PAID' });

    expect(
      await refs({
        status: 'CONFIRMED',
        started: 'true',
        packageId: desert.id,
        payment: 'PAID',
        from: '2020-06-01',
        to: '2020-06-01',
      }),
    ).toEqual([wanted]);
  });
});
