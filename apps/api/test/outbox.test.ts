import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { OutboxRepository } from '../src/modules/email/repository.js';
import { SlotRepository } from '../src/modules/slots/repository.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createBooking, createPackage, createSlot } from './factories.js';
import { business, client, startApp } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());
afterEach(() => vi.restoreAllMocks());

async function shop(app: FastifyInstance, capacity = 5) {
  const members = await business(app, prisma);
  const contactEmail = `desk-${randomUUID()}@example.com`;
  await prisma.tenant.update({ where: { id: members.tenant.id }, data: { contactEmail } });
  const pkg = await createPackage(prisma, members.tenant.id, 'safari', true);
  const slot = await createSlot(prisma, members.tenant.id, pkg.id, capacity);
  const order = {
    slotId: slot.id,
    partySize: 2,
    customerName: 'Amal Traveller',
    customerEmail: `amal-${randomUUID()}@example.com`,
    notes: 'No shellfish',
  };
  return { ...members, contactEmail, pkg, slot, order };
}

type Shop = Awaited<ReturnType<typeof shop>>;

const post = (app: FastifyInstance, slug: string, what: string, body: object, key?: string) =>
  client(app).send(
    'POST',
    `/api/t/${slug}/${what}`,
    body,
    key === undefined ? {} : { 'idempotency-key': key },
  );

const mails = (tenantId: string) =>
  prisma.emailOutbox.findMany({ where: { tenantId }, orderBy: { id: 'asc' } });

async function booked(app: FastifyInstance, { tenant, order }: Shop) {
  const response = await post(app, tenant.slug, 'bookings', order);
  expect(response.statusCode, response.body).toBe(201);
  await prisma.emailOutbox.deleteMany({ where: { tenantId: tenant.id } });
  return prisma.booking.findFirstOrThrow({ where: { tenantId: tenant.id } });
}

const move = (owner: Shop['owner'], id: string, status: string) =>
  owner.browser.send('PATCH', `/api/tenant/bookings/${id}`, { status });

describe('a new booking', () => {
  it('leaves one mail for the customer and one for the business', async () => {
    const app = await startApp();
    const { tenant, contactEmail, order } = await shop(app);

    const response = await post(app, tenant.slug, 'bookings', order);

    expect(response.statusCode, response.body).toBe(201);
    const { reference, id } = await prisma.booking.findFirstOrThrow({
      where: { tenantId: tenant.id },
    });
    const rows = await mails(tenant.id);
    expect(rows).toHaveLength(2);
    expect(rows).toMatchObject([
      {
        status: 'PENDING',
        toEmail: order.customerEmail,
        replyTo: contactEmail,
        subject: `We received your booking request ${reference}`,
      },
      {
        status: 'PENDING',
        toEmail: contactEmail,
        replyTo: order.customerEmail,
        subject: `New booking request ${reference}`,
      },
    ]);
    expect(rows[0]?.text).toContain('Desert tour');
    expect(rows[0]?.text).not.toContain('No shellfish');
    expect(rows[1]?.text).toContain('No shellfish');
    expect(rows[1]?.text).toContain(`http://localhost/dashboard/bookings?booking=${id}`);
  });

  it('writes no further mail when it is sent again', async () => {
    const app = await startApp();
    const { tenant, order } = await shop(app);
    const key = randomUUID();

    await post(app, tenant.slug, 'bookings', order, key);
    const again = await post(app, tenant.slug, 'bookings', order, key);

    expect(again.statusCode, again.body).toBe(201);
    expect(await mails(tenant.id)).toHaveLength(2);
  });

  it.each([
    ['the date is full', { partySize: 6 }, 409],
    ['the details are wrong', { customerEmail: 'nobody' }, 400],
  ])('writes none when %s', async (_n, change, status) => {
    const app = await startApp();
    const { tenant, order } = await shop(app);

    const response = await post(app, tenant.slug, 'bookings', { ...order, ...change });

    expect(response.statusCode, response.body).toBe(status);
    expect(await mails(tenant.id)).toEqual([]);
  });

  it('writes none when every try to take the places loses', async () => {
    const app = await startApp();
    const { tenant, order } = await shop(app);
    vi.spyOn(SlotRepository.prototype, 'adjustBooked').mockResolvedValue(false);

    const response = await post(app, tenant.slug, 'bookings', order);

    expect(response.statusCode, response.body).toBe(409);
    expect(await mails(tenant.id)).toEqual([]);
  });

  it('is not taken when its mail cannot be written', async () => {
    const app = await startApp();
    const { tenant, slot, order } = await shop(app);
    vi.spyOn(OutboxRepository.prototype, 'add').mockRejectedValue(new Error('no room'));

    const response = await post(app, tenant.slug, 'bookings', order);

    expect(response.statusCode).toBe(500);
    expect(await prisma.booking.count({ where: { tenantId: tenant.id } })).toBe(0);
    expect(await prisma.slot.findUniqueOrThrow({ where: { id: slot.id } })).toMatchObject({
      booked: 0,
    });
  });
});

describe('a question', () => {
  const asked = { name: 'Omar', email: 'omar@example.com', message: 'Is there water?' };

  it('leaves one mail for the business, naming the tour', async () => {
    const app = await startApp();
    const { tenant, contactEmail } = await shop(app);
    const key = randomUUID();

    const body = { ...asked, packageSlug: 'safari' };
    const response = await post(app, tenant.slug, 'inquiries', body, key);
    await post(app, tenant.slug, 'inquiries', body, key);

    expect(response.statusCode, response.body).toBe(201);
    const rows = await mails(tenant.id);
    expect(rows).toMatchObject([
      { toEmail: contactEmail, replyTo: asked.email, subject: 'New question from your page' },
    ]);
    expect(rows[0]?.text).toContain('Desert tour');
    expect(rows[0]?.text).toContain('Is there water?');
  });

  it('needs no tour', async () => {
    const app = await startApp();
    const { tenant } = await shop(app);

    expect((await post(app, tenant.slug, 'inquiries', asked)).statusCode).toBe(201);

    expect(await mails(tenant.id)).toHaveLength(1);
  });

  it('is not kept when its mail cannot be written', async () => {
    const app = await startApp();
    const { tenant } = await shop(app);
    vi.spyOn(OutboxRepository.prototype, 'add').mockRejectedValue(new Error('no room'));

    expect((await post(app, tenant.slug, 'inquiries', asked)).statusCode).toBe(500);

    expect(await prisma.inquiry.count({ where: { tenantId: tenant.id } })).toBe(0);
  });

  const askedAlready = (tenantId: string, many: number, minutesAgo: number) =>
    prisma.inquiry.createMany({
      data: Array.from({ length: many }, () => ({
        ...asked,
        tenantId,
        createdAt: new Date(Date.now() - minutesAgo * 60_000),
      })),
    });

  const NOTICE = 'More questions are waiting on your dashboard';

  // Anybody can ask, and every business's mail leaves through one account.
  it('is mailed up to the twentieth in an hour, and after that the business is told once', async () => {
    const app = await startApp();
    const { tenant, contactEmail } = await shop(app);
    await askedAlready(tenant.id, 19, 59);
    const unmailed = { ...asked, name: 'Zed Unmailed', message: 'See http://evil.example/x' };

    expect((await post(app, tenant.slug, 'inquiries', asked)).statusCode).toBe(201);
    expect(await mails(tenant.id)).toMatchObject([{ subject: 'New question from your page' }]);
    for (let n = 0; n < 3; n += 1) {
      expect((await post(app, tenant.slug, 'inquiries', unmailed)).statusCode).toBe(201);
    }

    const rows = await mails(tenant.id);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ toEmail: contactEmail, replyTo: null, subject: NOTICE });
    expect(rows[1]?.text).toContain('http://localhost/dashboard/inquiries');
    expect(`${rows[1]?.text} ${rows[1]?.html}`).not.toMatch(/Zed|evil|omar/);
    expect(await prisma.inquiry.count({ where: { tenantId: tenant.id } })).toBe(23);
    const where = { tenantId: tenant.id, action: 'inquiry.created' };
    expect(await prisma.auditLog.count({ where })).toBe(4);
  });

  it.each([
    [61, [NOTICE]],
    [59, []],
  ])('is told of again an hour after the last time, not sooner (%i minutes)', async (ago, told) => {
    const app = await startApp();
    const { tenant } = await shop(app);
    const questionNoticeAt = new Date(Date.now() - ago * 60_000);
    await prisma.tenant.update({ where: { id: tenant.id }, data: { questionNoticeAt } });
    await askedAlready(tenant.id, 25, 1);

    expect((await post(app, tenant.slug, 'inquiries', asked)).statusCode).toBe(201);

    expect((await mails(tenant.id)).map((row) => row.subject)).toEqual(told);
  });

  it('is told of once when several past the limit arrive together', async () => {
    const app = await startApp();
    const { tenant } = await shop(app);
    await askedAlready(tenant.id, 20, 1);

    const sent = await Promise.all(
      Array.from({ length: 6 }, () => post(app, tenant.slug, 'inquiries', asked)),
    );

    expect(sent.map((response) => response.statusCode)).toEqual(Array(6).fill(201));
    expect((await mails(tenant.id)).map((row) => row.subject)).toEqual([NOTICE]);
  });

  it('is mailed whatever was asked before that hour, or of another business', async () => {
    const app = await startApp();
    const { tenant } = await shop(app);
    const busy = await shop(app);
    await askedAlready(tenant.id, 30, 61);
    await askedAlready(busy.tenant.id, 30, 1);

    expect((await post(app, tenant.slug, 'inquiries', asked)).statusCode).toBe(201);

    expect(await mails(tenant.id)).toHaveLength(1);
  });
});

describe('a booking that changes', () => {
  it.each([
    ['CONFIRMED', 'Your booking is confirmed'],
    ['CANCELLED', 'Your booking was cancelled'],
  ])('to %s tells the customer once, however often it is asked', async (to, subject) => {
    const app = await startApp();
    const made = await shop(app);
    const { id, reference } = await booked(app, made);

    for (let n = 0; n < 2; n += 1) expect((await move(made.owner, id, to)).statusCode).toBe(200);

    expect(await mails(made.tenant.id)).toMatchObject([
      {
        toEmail: made.order.customerEmail,
        replyTo: made.contactEmail,
        subject: `${subject} ${reference}`,
      },
    ]);
  });

  it('tells them once when two cancel it at once', async () => {
    const app = await startApp();
    const made = await shop(app);
    const { id } = await booked(app, made);

    await Promise.all([move(made.owner, id, 'CANCELLED'), move(made.staff, id, 'CANCELLED')]);

    expect(await mails(made.tenant.id)).toHaveLength(1);
  });

  it('says nothing when it is completed, or when the move is refused', async () => {
    const app = await startApp();
    const made = await shop(app);
    const past = await prisma.slot.create({
      data: {
        tenantId: made.tenant.id,
        packageId: made.pkg.id,
        startsAt: new Date(Date.now() - 3_600_000),
        capacity: 5,
        booked: 1,
      },
    });
    const { id } = await createBooking(prisma, made.tenant.id, past.id, { status: 'CONFIRMED' });

    expect((await move(made.owner, id, 'COMPLETED')).statusCode).toBe(200);
    expect((await move(made.owner, id, 'CANCELLED')).statusCode).toBe(409);

    expect(await mails(made.tenant.id)).toEqual([]);
  });

  it('writes to nobody when the customer has been erased', async () => {
    const app = await startApp();
    const made = await shop(app);
    const { id } = await booked(app, made);
    await prisma.booking.update({
      where: { id },
      data: {
        anonymizedAt: new Date(),
        customerName: null,
        customerEmail: null,
        customerPhone: null,
        notes: null,
      },
    });

    expect((await move(made.owner, id, 'CANCELLED')).statusCode).toBe(200);

    expect(await mails(made.tenant.id)).toEqual([]);
  });

  it('does not change when its mail cannot be written', async () => {
    const app = await startApp();
    const made = await shop(app);
    const { id } = await booked(app, made);
    vi.spyOn(OutboxRepository.prototype, 'add').mockRejectedValue(new Error('no room'));

    expect((await move(made.owner, id, 'CANCELLED')).statusCode).toBe(500);

    expect(await prisma.booking.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: 'PENDING',
    });
    expect(await prisma.slot.findUniqueOrThrow({ where: { id: made.slot.id } })).toMatchObject({
      booked: 2,
    });
  });
});

describe('two businesses', () => {
  it('each get their own mail and no other', async () => {
    const app = await startApp();
    const [a, b] = [await shop(app), await shop(app)];

    await post(app, a.tenant.slug, 'bookings', a.order);
    await post(app, b.tenant.slug, 'bookings', b.order);

    for (const { tenant, contactEmail, order } of [a, b]) {
      const rows = await mails(tenant.id);
      expect(rows.map((row) => row.toEmail)).toEqual([order.customerEmail, contactEmail]);
      expect(rows.map((row) => row.replyTo)).toEqual([contactEmail, order.customerEmail]);
    }
  });
});
