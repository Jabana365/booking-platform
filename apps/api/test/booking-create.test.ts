import { randomUUID } from 'node:crypto';
import type { BookingConfirmationDto } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { newReference } from '../src/modules/bookings/reference.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createBooking, createPackage, createSlot, createTenant } from './factories.js';
import { business, client, startApp } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

// The real generator, which one test makes repeat itself.
vi.mock('../src/modules/bookings/reference.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/bookings/reference.js')>();
  return { newReference: vi.fn(actual.newReference) };
});

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const url = (slug: string) => `/api/t/${slug}/bookings`;
const noPlaces = { error: { code: 'CONFLICT', message: 'Not enough places left' } };

async function shop(capacity = 5, isPublished = true) {
  const tenant = await createTenant(prisma);
  const pkg = await createPackage(prisma, tenant.id, 'safari', isPublished);
  const slot = await createSlot(prisma, tenant.id, pkg.id, capacity);
  return { tenant, pkg, slot };
}

function order(slotId: string, partySize = 1) {
  return {
    slotId,
    partySize,
    customerName: 'Amal Traveller',
    customerEmail: `amal-${randomUUID()}@example.com`,
    customerPhone: '+971 50 123 4567',
  };
}

const book = (app: FastifyInstance, slug: string, body: object) =>
  client(app).send('POST', url(slug), body);

const slotRow = (id: string) => prisma.slot.findUniqueOrThrow({ where: { id } });
const bookingsOf = (tenantId: string) => prisma.booking.findMany({ where: { tenantId } });
const auditOf = (tenantId: string) => prisma.auditLog.findMany({ where: { tenantId } });

async function nothingWritten(tenantId: string, slotId: string) {
  expect(await slotRow(slotId)).toMatchObject({ booked: 0, version: 0 });
  expect(await bookingsOf(tenantId)).toEqual([]);
  expect(await auditOf(tenantId)).toEqual([]);
}

describe('booking a slot', () => {
  it('takes the places, prices the party and audits without customer data', async () => {
    const app = await startApp();
    const { tenant, slot } = await shop();
    const body = { ...order(slot.id, 3), notes: 'No shellfish\nWindow seat' };

    const response = await book(app, tenant.slug, body);

    expect(response.statusCode).toBe(201);
    const { booking } = response.json<{ booking: BookingConfirmationDto }>();
    expect(booking).toEqual({
      reference: expect.stringMatching(/^[A-HJ-KM-NP-TV-Z2-9]{8}$/),
      status: 'PENDING',
      packageTitle: 'Desert tour',
      startsAt: slot.startsAt.toISOString(),
      partySize: 3,
      totalCents: 15_000,
      currency: 'USD',
      payment: null,
    });
    expect(await slotRow(slot.id)).toMatchObject({ booked: 3, version: 1 });
    const [row] = await bookingsOf(tenant.id);
    expect(row).toMatchObject({
      reference: booking.reference,
      customerEmail: body.customerEmail,
      notes: 'No shellfish\nWindow seat',
    });
    const audit = await auditOf(tenant.id);
    expect(audit).toMatchObject([
      { action: 'booking.created', entityId: row?.id, actorUserId: null },
    ]);
    for (const secret of [body.customerName, body.customerEmail, body.customerPhone, 'shellfish']) {
      expect(JSON.stringify(audit)).not.toContain(secret);
    }
  });

  it('refuses more people than there are places', async () => {
    const app = await startApp();
    const { tenant, slot } = await shop(2);

    const response = await book(app, tenant.slug, order(slot.id, 3));

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual(noPlaces);
    await nothingWritten(tenant.id, slot.id);
  });

  it.each([
    { capacity: 5, requests: 20, party: 1, winners: 5 },
    { capacity: 7, requests: 10, party: 3, winners: 2 },
    // Far more at once than any one attempt could outlast by retrying.
    { capacity: 60, requests: 60, party: 1, winners: 60 },
    { capacity: 60, requests: 90, party: 1, winners: 60 },
  ])(
    'sells exactly what exists when $requests parties of $party want $capacity places',
    async ({ capacity, requests, party, winners }) => {
      const app = await startApp();
      const { tenant, slot } = await shop(capacity);

      const responses = await Promise.all(
        Array.from({ length: requests }, () => book(app, tenant.slug, order(slot.id, party))),
      );

      const statuses = responses.map(({ statusCode }) => statusCode);
      expect(statuses.filter((status) => status === 201)).toHaveLength(winners);
      const refused = responses.filter(({ statusCode }) => statusCode !== 201);
      expect(refused.map((response) => response.json())).toEqual(
        Array.from({ length: requests - winners }, () => noPlaces),
      );
      expect(await slotRow(slot.id)).toMatchObject({ booked: winners * party });
      expect(await bookingsOf(tenant.id)).toHaveLength(winners);
      expect(await auditOf(tenant.id)).toHaveLength(winners);
    },
  );

  it('lets the business cancel and resize a slot in the middle of a rush', async () => {
    const app = await startApp();
    const { tenant, owner } = await business(app, prisma);
    const pkg = await createPackage(prisma, tenant.id, 'safari', true);
    const slot = await createSlot(prisma, tenant.id, pkg.id, 100);
    expect((await book(app, tenant.slug, order(slot.id))).statusCode).toBe(201);
    const [earlier] = await bookingsOf(tenant.id);

    const rush = Array.from({ length: 90 }, () => book(app, tenant.slug, order(slot.id)));
    const [resized, cancelled, ...booked] = await Promise.all([
      owner.browser.send('PATCH', `/api/tenant/slots/${slot.id}`, { capacity: 95 }),
      owner.browser.send('PATCH', `/api/tenant/bookings/${earlier?.id}`, { status: 'CANCELLED' }),
      ...rush,
    ]);

    expect([resized?.statusCode, cancelled?.statusCode]).toEqual([200, 200]);
    expect(booked.map(({ statusCode }) => statusCode)).toEqual(Array(90).fill(201));
    expect(await slotRow(slot.id)).toMatchObject({ booked: 90, capacity: 95 });
  });

  it('tries again when a reference is already taken', async () => {
    const app = await startApp();
    const { tenant, slot } = await shop();
    const earlier = await createBooking(prisma, tenant.id, slot.id);
    vi.mocked(newReference).mockReturnValueOnce(earlier.reference);

    const response = await book(app, tenant.slug, order(slot.id));

    expect(response.statusCode).toBe(201);
    expect(response.json().booking.reference).not.toBe(earlier.reference);
    expect(await slotRow(slot.id)).toMatchObject({ booked: 1 });
  });
});

describe('what a visitor may not book', () => {
  it("answers another business's slot like a missing one", async () => {
    const app = await startApp();
    const mine = await shop();
    const theirs = await shop();

    for (const slotId of [theirs.slot.id, randomUUID()]) {
      const response = await book(app, mine.tenant.slug, order(slotId));
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Slot not found' } });
    }
    await nothingWritten(theirs.tenant.id, theirs.slot.id);
    await nothingWritten(mine.tenant.id, mine.slot.id);
  });

  it('refuses a past slot and an unpublished package', async () => {
    const app = await startApp();
    const draft = await shop(5, false);
    const open = await shop();
    const past = await prisma.slot.create({
      data: { tenantId: open.tenant.id, packageId: open.pkg.id, startsAt: new Date(0), capacity: 5 },
    });

    expect((await book(app, draft.tenant.slug, order(draft.slot.id))).statusCode).toBe(404);
    expect((await book(app, open.tenant.slug, order(past.id))).statusCode).toBe(404);
    await nothingWritten(draft.tenant.id, draft.slot.id);
    await nothingWritten(open.tenant.id, past.id);
  });

  it('refuses a suspended business', async () => {
    const app = await startApp();
    const { tenant, slot } = await shop();
    await prisma.tenant.update({ where: { id: tenant.id }, data: { status: 'SUSPENDED' } });

    expect((await book(app, tenant.slug, order(slot.id))).statusCode).toBe(404);
    await nothingWritten(tenant.id, slot.id);
  });

  it.each([
    { notes: 'a\u0000b' },
    { partySize: 0 },
    { partySize: 101 },
    { totalCents: 1 },
    { tenantId: randomUUID() },
  ])('answers 400 to %j', async (change) => {
    const app = await startApp();
    const { tenant, slot } = await shop();

    const response = await book(app, tenant.slug, { ...order(slot.id), ...change });

    expect(response.statusCode).toBe(400);
    await nothingWritten(tenant.id, slot.id);
  });

  it('needs the CSRF token and an allowed origin, like every write', async () => {
    const app = await startApp();
    const { tenant, slot } = await shop();

    const forged = await client(app, 'https://elsewhere.example').send(
      'POST',
      url(tenant.slug),
      order(slot.id),
    );
    const bare = await app.inject({
      method: 'POST',
      url: url(tenant.slug),
      headers: { origin: 'http://localhost' },
      payload: order(slot.id),
    });

    expect(forged.statusCode).toBe(403);
    expect(bare.statusCode).toBe(403);
    await nothingWritten(tenant.id, slot.id);
  });
});
