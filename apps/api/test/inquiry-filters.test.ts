import type { InquiryDto } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import type { $Enums } from '../src/generated/prisma/client.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createPackage } from './factories.js';
import { business, startApp } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

interface Found {
  inquiries: InquiryDto[];
  nextCursor: string | null;
}

// A business in Dubai (UTC+4) with two tours, and a way to have questions asked at a chosen moment
// and read its list back through a filter.
async function desk(app: FastifyInstance) {
  const members = await business(app, prisma);
  const tenantId = members.tenant.id;
  await prisma.tenant.update({ where: { id: tenantId }, data: { timezone: 'Asia/Dubai' } });
  const desert = await createPackage(prisma, tenantId);
  const sea = await createPackage(prisma, tenantId);
  let made = 0;

  // The message names the question, so that a test can tell which came back.
  const ask = async (
    tour: { id: string } | null,
    askedAt: string,
    status: $Enums.InquiryStatus = 'NEW',
  ) => {
    const message = `question ${(made += 1)}`;
    await prisma.inquiry.create({
      data: {
        tenantId,
        packageId: tour?.id ?? null,
        status,
        name: 'Amal',
        email: 'amal@example.com',
        message,
        createdAt: new Date(askedAt),
      },
    });
    return message;
  };

  const page = async (query: Record<string, string>, as = members.staff) => {
    const response = await as.browser.get(`/api/tenant/inquiries?${new URLSearchParams(query)}`);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<Found>();
  };
  const asked = async (query: Record<string, string>, as = members.staff) =>
    (await page(query, as)).inquiries.map(({ message }) => message ?? '').toSorted();

  return { ...members, desert, sea, ask, page, asked };
}

const sorted = (...messages: string[]) => messages.toSorted();

describe('questions by the day they were asked', () => {
  it("counts days in the business's own time zone, both ends included", async () => {
    const { ask, asked } = await desk(await startApp());
    // 1 January 00:00, 1 January 23:59, 2 January 00:00 and 2 January 01:00 in Dubai.
    const midnight = await ask(null, '2029-12-31T20:00:00Z');
    const lateOn1st = await ask(null, '2030-01-01T19:59:00Z');
    const midnightAfter = await ask(null, '2030-01-01T20:00:00Z');
    const earlyOn2nd = await ask(null, '2030-01-01T21:00:00Z');

    expect(await asked({ from: '2030-01-02' })).toEqual(sorted(midnightAfter, earlyOn2nd));
    expect(await asked({ to: '2030-01-01' })).toEqual(sorted(midnight, lateOn1st));
    expect(await asked({ from: '2030-01-02', to: '2030-01-02' })).toEqual(
      sorted(midnightAfter, earlyOn2nd),
    );
  });

  it('refuses a first day after the last', async () => {
    const { staff } = await desk(await startApp());

    const response = await staff.browser.get('/api/tenant/inquiries?from=2030-01-03&to=2030-01-02');

    expect(response.statusCode).toBe(400);
  });
});

describe('questions by tour', () => {
  it("shows one tour's questions, not a general one, and nothing for another business's tour", async () => {
    const app = await startApp();
    const mine = await desk(app);
    const other = await desk(app);
    const aboutDesert = await mine.ask(mine.desert, '2030-02-01T08:00:00Z');
    await mine.ask(mine.sea, '2030-02-01T08:00:00Z');
    await mine.ask(null, '2030-02-01T08:00:00Z');
    const theirs = await other.ask(other.desert, '2030-02-01T08:00:00Z');

    expect(await mine.asked({ packageId: mine.desert.id })).toEqual([aboutDesert]);
    expect(await mine.asked({ packageId: other.desert.id })).toEqual([]);
    expect(await mine.asked({ packageId: '01900000-0000-7000-8000-000000000000' })).toEqual([]);
    expect(await other.asked({ packageId: other.desert.id })).toEqual([theirs]);
  });

  it('keeps the filter on every page, and combines with the status', async () => {
    const { desert, sea, ask, page, asked } = await desk(await startApp());
    const wanted: string[] = [];
    for (let day = 1; day <= 5; day += 1) {
      wanted.push(await ask(desert, `2030-03-0${day}T08:00:00Z`));
      await ask(sea, `2030-03-0${day}T09:00:00Z`);
    }
    const closed = await ask(desert, '2030-03-06T08:00:00Z', 'CLOSED');

    const seen: string[][] = [];
    let cursor: string | null = null;
    do {
      const found: Found = await page({
        packageId: desert.id,
        status: 'NEW',
        limit: '2',
        ...(cursor && { cursor }),
      });
      seen.push(found.inquiries.map(({ message }) => message ?? ''));
      cursor = found.nextCursor;
    } while (cursor);

    expect(seen.map((one) => one.length)).toEqual([2, 2, 1]);
    expect(seen.flat().toSorted()).toEqual(wanted.toSorted());
    expect(await asked({ packageId: desert.id, status: 'CLOSED' })).toEqual([closed]);
  });
});
