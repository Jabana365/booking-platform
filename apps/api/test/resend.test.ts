import { randomUUID } from 'node:crypto';
import type { BookingConfirmationDto } from '@booking/shared';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrisma } from '../src/plugins/prisma.js';
import { createPackage, createSlot, createTenant } from './factories.js';
import { client, startApp, whileUncommitted } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const otherwise = {
  error: { code: 'UNPROCESSABLE', message: 'This request was already sent with different details' },
};

async function shop(capacity = 5) {
  const tenant = await createTenant(prisma);
  const pkg = await createPackage(prisma, tenant.id, 'safari', true);
  const slot = await createSlot(prisma, tenant.id, pkg.id, capacity);
  const order = {
    slotId: slot.id,
    partySize: 2,
    customerName: 'Amal Traveller',
    customerEmail: `amal-${randomUUID()}@example.com`,
  };
  return { tenant, pkg, slot, order };
}

const send = (
  app: FastifyInstance,
  slug: string,
  what: 'bookings' | 'inquiries',
  body: object,
  key?: string,
) =>
  client(app).send(
    'POST',
    `/api/t/${slug}/${what}`,
    body,
    key === undefined ? {} : { 'idempotency-key': key },
  );

const confirmation = (response: LightMyRequestResponse) => {
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{ booking: BookingConfirmationDto }>().booking;
};

const slotRow = (id: string) => prisma.slot.findUniqueOrThrow({ where: { id } });
const bookingsOf = (tenantId: string) => prisma.booking.findMany({ where: { tenantId } });
const inquiriesOf = (tenantId: string) => prisma.inquiry.findMany({ where: { tenantId } });
const auditCount = (tenantId: string) => prisma.auditLog.count({ where: { tenantId } });

describe('a booking sent again', () => {
  it('answers as the first time and changes nothing', async () => {
    const app = await startApp();
    const { tenant, slot, order } = await shop();
    const key = randomUUID();

    const first = confirmation(await send(app, tenant.slug, 'bookings', order, key));
    const again = confirmation(await send(app, tenant.slug, 'bookings', order, key));

    expect(again).toEqual(first);
    expect(await bookingsOf(tenant.id)).toHaveLength(1);
    expect(await slotRow(slot.id)).toMatchObject({ booked: 2, version: 1 });
    expect(await auditCount(tenant.id)).toBe(1);
  });

  it('counts once when ten arrive together', async () => {
    const app = await startApp();
    const { tenant, slot, order } = await shop(2);
    const key = randomUUID();

    const answers = await Promise.all(
      Array.from({ length: 10 }, () => send(app, tenant.slug, 'bookings', order, key)),
    );

    expect(new Set(answers.map((answer) => confirmation(answer).reference)).size).toBe(1);
    expect(await bookingsOf(tenant.id)).toHaveLength(1);
    expect((await slotRow(slot.id)).booked).toBe(2);
  });

  // As a second process would: the first one's row is written but not yet committed.
  it('waits for a first send that is still being written', async () => {
    const app = await startApp();
    const { tenant, slot, order } = await shop();
    const key = randomUUID();
    const { slotId, ...details } = order;

    const { response, waited } = await whileUncommitted(
      prisma,
      (tx) =>
        tx.booking.create({
          data: {
            ...details,
            tenantId: tenant.id,
            slotId,
            idempotencyKey: key,
            reference: 'FIRSTONE',
            totalCents: 10_000,
            currency: 'USD',
          },
        }),
      () => send(app, tenant.slug, 'bookings', order, key),
    );

    expect(waited).toBe(true);
    expect(confirmation(response).reference).toBe('FIRSTONE');
    expect(await bookingsOf(tenant.id)).toHaveLength(1);
    expect((await slotRow(slot.id)).booked).toBe(0);
  });

  it.each([
    ['another party size', { partySize: 1 }],
    ['another name', { customerName: 'Somebody Else' }],
    ['a phone it did not have', { customerPhone: '+971 50 000 0000' }],
    ['notes it did not have', { notes: 'Window seat' }],
  ])('is refused with %s', async (_name, change) => {
    const app = await startApp();
    const { tenant, slot, order } = await shop();
    const key = randomUUID();
    confirmation(await send(app, tenant.slug, 'bookings', order, key));

    const response = await send(app, tenant.slug, 'bookings', { ...order, ...change }, key);

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual(otherwise);
    expect(await bookingsOf(tenant.id)).toHaveLength(1);
    expect((await slotRow(slot.id)).booked).toBe(2);
    expect(await auditCount(tenant.id)).toBe(1);
  });

  it('is refused for another time', async () => {
    const app = await startApp();
    const { tenant, pkg, order } = await shop();
    const later = await createSlot(prisma, tenant.id, pkg.id);
    const key = randomUUID();
    confirmation(await send(app, tenant.slug, 'bookings', order, key));

    const response = await send(app, tenant.slug, 'bookings', { ...order, slotId: later.id }, key);

    expect(response.statusCode).toBe(422);
    expect((await slotRow(later.id)).booked).toBe(0);
  });

  it.each([
    ['filled up', { booked: 5 }],
    ['started', { startsAt: new Date(Date.UTC(2020, 0, 1)) }],
  ])('is still answered after the time has %s', async (_name, change) => {
    const app = await startApp();
    const { tenant, slot, order } = await shop();
    const key = randomUUID();
    const first = confirmation(await send(app, tenant.slug, 'bookings', order, key));
    const changed = await prisma.slot.update({ where: { id: slot.id }, data: change });

    const again = confirmation(await send(app, tenant.slug, 'bookings', order, key));

    expect(again.reference).toBe(first.reference);
    expect(again.startsAt).toBe(changed.startsAt.toISOString());
  });

  it('is still answered after its tour has been taken down', async () => {
    const app = await startApp();
    const { tenant, pkg, order } = await shop();
    const key = randomUUID();
    const first = confirmation(await send(app, tenant.slug, 'bookings', order, key));
    await prisma.package.update({ where: { id: pkg.id }, data: { isPublished: false } });

    expect(confirmation(await send(app, tenant.slug, 'bookings', order, key))).toEqual(first);
  });

  it('shows where the booking stands now', async () => {
    const app = await startApp();
    const { tenant, order } = await shop();
    const key = randomUUID();
    confirmation(await send(app, tenant.slug, 'bookings', order, key));
    const where = { tenantId: tenant.id };
    await prisma.booking.updateMany({ where, data: { status: 'CONFIRMED' } });

    const again = confirmation(await send(app, tenant.slug, 'bookings', order, key));

    expect(again.status).toBe('CONFIRMED');
  });

  it('belongs to one business: the same key elsewhere is a booking of its own', async () => {
    const app = await startApp();
    const here = await shop();
    const there = await shop();
    const key = randomUUID();

    const first = confirmation(await send(app, here.tenant.slug, 'bookings', here.order, key));
    const second = confirmation(await send(app, there.tenant.slug, 'bookings', there.order, key));

    expect(second.reference).not.toBe(first.reference);
    expect(await bookingsOf(here.tenant.id)).toHaveLength(1);
    expect(await bookingsOf(there.tenant.id)).toHaveLength(1);
  });

  it('is two bookings without a key', async () => {
    const app = await startApp();
    const { tenant, order } = await shop();

    confirmation(await send(app, tenant.slug, 'bookings', order));
    confirmation(await send(app, tenant.slug, 'bookings', order));

    expect(await bookingsOf(tenant.id)).toHaveLength(2);
  });

  it.each(['abc', ''])('refuses the key %j', async (key) => {
    const app = await startApp();
    const { tenant, order } = await shop();

    const response = await send(app, tenant.slug, 'bookings', order, key);

    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toContain('headers.idempotency-key: ');
    expect(await bookingsOf(tenant.id)).toEqual([]);
  });
});

describe('a question sent again', () => {
  const question = { name: 'Amal', email: 'amal@example.com', message: 'Is lunch included?' };
  const received = (response: LightMyRequestResponse) => {
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toEqual({ received: true });
  };

  it('is kept once', async () => {
    const app = await startApp();
    const { tenant } = await shop();
    const key = randomUUID();

    received(await send(app, tenant.slug, 'inquiries', question, key));
    received(await send(app, tenant.slug, 'inquiries', question, key));

    expect(await inquiriesOf(tenant.id)).toHaveLength(1);
    expect(await auditCount(tenant.id)).toBe(1);
  });

  it.each([
    ['another message', { message: 'Is there shade?' }],
    ['a tour it was not about', { packageSlug: 'safari' }],
    ['a phone it did not have', { phone: '+971 50 000 0000' }],
  ])('is refused with %s', async (_name, change) => {
    const app = await startApp();
    const { tenant } = await shop();
    const key = randomUUID();
    received(await send(app, tenant.slug, 'inquiries', question, key));

    const response = await send(app, tenant.slug, 'inquiries', { ...question, ...change }, key);

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual(otherwise);
    expect(await inquiriesOf(tenant.id)).toHaveLength(1);
  });

  it('is still answered after its tour has been taken down', async () => {
    const app = await startApp();
    const { tenant, pkg } = await shop();
    const key = randomUUID();
    const about = { ...question, packageSlug: 'safari' };
    received(await send(app, tenant.slug, 'inquiries', about, key));
    await prisma.package.update({ where: { id: pkg.id }, data: { isPublished: false } });

    received(await send(app, tenant.slug, 'inquiries', about, key));

    expect(await inquiriesOf(tenant.id)).toHaveLength(1);
  });

  it('waits for a first send that is still being written', async () => {
    const app = await startApp();
    const { tenant } = await shop();
    const key = randomUUID();

    const { response, waited } = await whileUncommitted(
      prisma,
      (tx) =>
        tx.inquiry.create({ data: { ...question, tenantId: tenant.id, idempotencyKey: key } }),
      () => send(app, tenant.slug, 'inquiries', question, key),
    );

    expect(waited).toBe(true);
    received(response);
    expect(await inquiriesOf(tenant.id)).toHaveLength(1);
  });

  it('refuses a key that is not one', async () => {
    const app = await startApp();
    const { tenant } = await shop();

    expect((await send(app, tenant.slug, 'inquiries', question, 'abc')).statusCode).toBe(400);
    expect(await inquiriesOf(tenant.id)).toEqual([]);
  });
});
