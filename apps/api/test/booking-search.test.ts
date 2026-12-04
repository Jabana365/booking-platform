import type { BookingDto } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { newReference } from '../src/modules/bookings/reference.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createBooking, createPackage, createSlot } from './factories.js';
import { business, client, signedIn, startApp } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const url = '/api/tenant/bookings/search';

interface Found {
  bookings: BookingDto[];
  nextCursor: string | null;
}

// A business with a departure to book on, and a way to search its bookings.
async function desk(app: FastifyInstance) {
  const members = await business(app, prisma);
  const tenantId = members.tenant.id;
  const slot = await createSlot(prisma, tenantId, (await createPackage(prisma, tenantId)).id);
  let made = 0;
  const book = async (customerName: string, customerEmail = `c${(made += 1)}@example.com`) => {
    const booking = await createBooking(prisma, tenantId, slot.id, {
      createdAt: new Date(Date.UTC(2029, 0, 1, 0, 0, (made += 1))),
    });
    return prisma.booking.update({
      where: { id: booking.id },
      data: { reference: newReference(), customerName, customerEmail },
    });
  };
  const search = async (body: object) => {
    const response = await members.staff.browser.send('POST', url, body);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<Found>();
  };
  const names = async (q: string) =>
    (await search({ q })).bookings.map(({ customerName }) => customerName).toSorted();
  return { ...members, book, search, names };
}

describe('finding a booking', () => {
  it('finds it by reference, by name and by email, in any case', async () => {
    const { book, search, names } = await desk(await startApp());
    const wanted = await book('Maria Gonzalez', 'mgz@travel.example.com');
    await book('Someone Else');

    const whole = await search({ q: wanted.reference });
    expect(whole.bookings).toMatchObject([
      { id: wanted.id, reference: wanted.reference, slot: { packageTitle: 'Desert tour' } },
    ]);
    expect(whole.nextCursor).toBeNull();
    expect(await names(wanted.reference.slice(0, 4).toLowerCase())).toContain('Maria Gonzalez');
    expect(await names('GONZ')).toEqual(['Maria Gonzalez']);
    expect(await names('Travel.Example')).toEqual(['Maria Gonzalez']);
    expect(await names('nobody of that name')).toEqual([]);
  });

  it('takes wildcard characters and quotes literally', async () => {
    const { book, names } = await desk(await startApp());
    for (const name of [
      'Ann 100% Sure',
      'Ben 100 Pines',
      'Cat Under_score',
      'Dan Peter Smith',
      'Eve Back\\slash',
      "Fay O'Brien",
    ]) {
      await book(name);
    }

    expect(await names('0%')).toEqual(['Ann 100% Sure']);
    expect(await names('%%')).toEqual([]);
    expect(await names('r_s')).toEqual(['Cat Under_score']);
    expect(await names('__')).toEqual([]);
    expect(await names('k\\s')).toEqual(['Eve Back\\slash']);
    expect(await names('a\\')).toEqual([]);
    expect(await names("o'b")).toEqual(["Fay O'Brien"]);
  });

  it('pages newest first', async () => {
    const { book, search } = await desk(await startApp());
    const made = [await book('Ola One'), await book('Ola Two'), await book('Ola Three')];

    const first = await search({ q: 'ola', limit: 2 });
    const second = await search({ q: 'ola', limit: 2, cursor: first.nextCursor });

    expect([...first.bookings, ...second.bookings].map(({ id }) => id)).toEqual(
      made.map(({ id }) => id).toReversed(),
    );
    expect(second.nextCursor).toBeNull();
  });

  it("never finds or accepts another business's booking", async () => {
    const app = await startApp();
    const a = await desk(app);
    const b = await desk(app);
    const theirs = await a.book('Zed Unique', 'zed@only-a.example.com');

    for (const q of ['Zed Unique', 'only-a', theirs.reference]) {
      expect((await b.search({ q })).bookings, q).toEqual([]);
    }
    const response = await b.staff.browser.send('POST', url, { q: 'zed', cursor: theirs.id });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: { code: 'BAD_REQUEST', message: 'Unknown cursor' } });
  });

  it('is for members of a business, in a body, from this site', async () => {
    const app = await startApp();
    const { owner, staff } = await business(app, prisma);
    const admin = await signedIn(app, prisma, 'SUPER_ADMIN', null);
    const body = { q: 'ab' };
    const status = async (browser: ReturnType<typeof client>, to = url, sent: object = body) =>
      (await browser.send('POST', to, sent)).statusCode;

    expect(await status(owner.browser)).toBe(200);
    expect(await status(client(app))).toBe(401);
    expect(await status(admin.browser)).toBe(403);
    expect(await status(staff.browser, `${url}?q=ab`)).toBe(400);
    expect(await status(staff.browser, url, { q: 'ab', tenantId: 'x' })).toBe(400);
    expect(await status(staff.browser, url, { q: 'a' })).toBe(400);

    const foreign = client(app, 'https://evil.example.com');
    for (const [name, value] of staff.browser.cookies) foreign.cookies.set(name, value);
    expect(await status(foreign)).toBe(403);
    const withoutToken = await app.inject({
      method: 'POST',
      url,
      cookies: Object.fromEntries(staff.browser.cookies),
      headers: { origin: 'http://localhost', 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });
    expect(withoutToken.statusCode).toBe(403);
  });
});
