import { randomUUID } from 'node:crypto';
import type { BookingDto, BookingStatus } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrisma } from '../src/plugins/prisma.js';
import { createBooking, createPackage, createSlot } from './factories.js';
import { business, startApp, whileUncommitted } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const url = '/api/tenant/bookings';
const notFound = { error: { code: 'NOT_FOUND', message: 'Booking not found' } };
const conflict = (message: string) => ({ error: { code: 'CONFLICT', message } });

const slotRow = (id: string) => prisma.slot.findUniqueOrThrow({ where: { id } });
const bookingRow = (id: string) => prisma.booking.findUniqueOrThrow({ where: { id } });
const auditOf = (entityId: string) =>
  prisma.auditLog.findMany({ where: { entityId }, orderBy: { id: 'asc' } });

// A business with one booking of two places, on a slot that has already started or not.
async function withBooking(
  app: FastifyInstance,
  { status = 'PENDING', started = false }: { status?: BookingStatus; started?: boolean } = {},
) {
  const members = await business(app, prisma);
  const pkg = await createPackage(prisma, members.tenant.id);
  const slot = started
    ? await prisma.slot.create({
        data: { tenantId: members.tenant.id, packageId: pkg.id, startsAt: new Date(0), capacity: 5 },
      })
    : await createSlot(prisma, members.tenant.id, pkg.id, 5);
  const booked = status === 'CANCELLED' ? 0 : 2;
  await prisma.slot.update({ where: { id: slot.id }, data: { booked } });
  const booking = await createBooking(prisma, members.tenant.id, slot.id, { status, partySize: 2 });
  return { ...members, pkg, slot: await slotRow(slot.id), booking };
}

describe('moving a booking along', () => {
  it.each<[BookingStatus, BookingStatus, number]>([
    ['PENDING', 'CONFIRMED', 2],
    ['PENDING', 'CANCELLED', 0],
    ['CONFIRMED', 'CANCELLED', 0],
    ['CONFIRMED', 'COMPLETED', 2],
  ])('takes %s to %s, leaving %i places taken', async (from, to, taken) => {
    const { staff, slot, booking } = await withBooking(await startApp(), {
      status: from,
      started: true,
    });

    const response = await staff.browser.send('PATCH', `${url}/${booking.id}`, { status: to });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ booking: BookingDto }>().booking).toMatchObject({ status: to });
    expect((await bookingRow(booking.id)).status).toBe(to);
    expect(await slotRow(slot.id)).toMatchObject({
      booked: taken,
      version: taken === 0 ? slot.version + 1 : slot.version,
    });
    expect(await auditOf(booking.id)).toMatchObject([
      { action: 'booking.status_changed', actorUserId: staff.user.id, metadata: { from, to } },
    ]);
  });

  it.each<[BookingStatus, BookingStatus]>([
    ['PENDING', 'COMPLETED'],
    ['CANCELLED', 'CONFIRMED'],
    ['CANCELLED', 'COMPLETED'],
    ['COMPLETED', 'CONFIRMED'],
    ['COMPLETED', 'CANCELLED'],
  ])('refuses to take %s to %s', async (from, to) => {
    const { owner, slot, booking } = await withBooking(await startApp(), {
      status: from,
      started: true,
    });

    const response = await owner.browser.send('PATCH', `${url}/${booking.id}`, { status: to });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual(conflict(`Booking cannot move from ${from} to ${to}`));
    expect(await bookingRow(booking.id)).toEqual(booking);
    expect(await slotRow(slot.id)).toEqual(slot);
  });

  it('writes nothing for the status it already has', async () => {
    const { owner, slot, booking } = await withBooking(await startApp(), { status: 'CANCELLED' });

    const response = await owner.browser.send('PATCH', `${url}/${booking.id}`, {
      status: 'CANCELLED',
    });

    expect(response.statusCode).toBe(200);
    expect(await slotRow(slot.id)).toEqual(slot);
    expect(await auditOf(booking.id)).toEqual([]);
  });

  it('does not complete a booking before its slot starts', async () => {
    const { owner, booking } = await withBooking(await startApp(), { status: 'CONFIRMED' });

    const response = await owner.browser.send('PATCH', `${url}/${booking.id}`, {
      status: 'COMPLETED',
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual(conflict('This slot has not started yet'));
  });

  it('releases the places once when cancelled twice at the same moment', async () => {
    const { owner, staff, slot, booking } = await withBooking(await startApp());
    const cancel = (browser: typeof owner.browser) =>
      browser.send('PATCH', `${url}/${booking.id}`, { status: 'CANCELLED' });

    const responses = await Promise.all([cancel(owner.browser), cancel(staff.browser)]);

    expect(responses.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
    expect(await slotRow(slot.id)).toMatchObject({ booked: 0 });
    expect(await auditOf(booking.id)).toHaveLength(1);
  });

  it('keeps both effects when a booking lands during a cancellation', async () => {
    const { owner, slot, booking } = await withBooking(await startApp());

    const { response, waited } = await whileUncommitted(
      prisma,
      (tx) =>
        tx.slot.update({
          where: { id: slot.id },
          data: { booked: { increment: 3 }, version: { increment: 1 } },
        }),
      () => owner.browser.send('PATCH', `${url}/${booking.id}`, { status: 'CANCELLED' }),
    );

    expect(waited).toBe(true);
    expect(response.statusCode).toBe(200);
    expect(await slotRow(slot.id)).toMatchObject({ booked: 3 });
    expect(await auditOf(booking.id)).toHaveLength(1);
  });
});

describe('the booking list', () => {
  it('shows a booking with its slot and package', async () => {
    const { staff, pkg, slot, booking } = await withBooking(await startApp());

    const response = await staff.browser.get(`${url}/${booking.id}`);

    expect(response.json<{ booking: BookingDto }>().booking).toEqual({
      id: booking.id,
      reference: booking.reference,
      status: 'PENDING',
      partySize: 2,
      totalCents: 5000,
      currency: 'USD',
      customerName: 'Test Customer',
      customerEmail: 'customer@example.com',
      customerPhone: null,
      notes: null,
      createdAt: booking.createdAt.toISOString(),
      slot: {
        id: slot.id,
        startsAt: slot.startsAt.toISOString(),
        packageId: pkg.id,
        packageTitle: pkg.title,
      },
      payment: null,
    });
  });

  it('pages newest first without repeating, even among equal times', async () => {
    const { owner, tenant, slot, booking } = await withBooking(await startApp());
    const createdAt = new Date('2026-01-01T00:00:00Z');
    const older = [];
    for (let i = 0; i < 4; i += 1) {
      older.push(await createBooking(prisma, tenant.id, slot.id, { createdAt }));
    }
    const expected = [booking.id, ...older.map(({ id }) => id).sort().reverse()];

    const pages: string[][] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `&cursor=${cursor}` : '';
      const response = await owner.browser.get(`${url}?limit=2${query}`);
      const page = response.json<{ bookings: BookingDto[]; nextCursor: string | null }>();
      pages.push(page.bookings.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor && pages.length < 5);

    expect(pages.map((page) => page.length)).toEqual([2, 2, 1]);
    expect(pages.flat()).toEqual(expected);
  });

  it('filters by status', async () => {
    const { owner, tenant, slot } = await withBooking(await startApp());
    const done = await createBooking(prisma, tenant.id, slot.id, { status: 'COMPLETED' });

    const response = await owner.browser.get(`${url}?status=COMPLETED`);

    expect(response.json()).toMatchObject({ bookings: [{ id: done.id }], nextCursor: null });
  });

  it("keeps another business's bookings out of reach", async () => {
    const app = await startApp();
    const a = await withBooking(app);
    const b = await business(app, prisma);

    expect((await b.owner.browser.get(url)).json()).toEqual({ bookings: [], nextCursor: null });
    for (const response of [
      await b.owner.browser.get(`${url}/${a.booking.id}`),
      await b.owner.browser.send('PATCH', `${url}/${a.booking.id}`, { status: 'CANCELLED' }),
      await b.owner.browser.get(`${url}/${randomUUID()}`),
    ]) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(notFound);
    }
    const stolen = await b.owner.browser.get(`${url}?cursor=${a.booking.id}`);
    expect(stolen.statusCode).toBe(400);
    expect(await bookingRow(a.booking.id)).toEqual(a.booking);
    expect(await slotRow(a.slot.id)).toEqual(a.slot);
  });
});
