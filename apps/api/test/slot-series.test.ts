import type { SeriesResultDto } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { addDays, localDate, weekdayOf } from '../src/modules/slots/zone.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createPackage } from './factories.js';
import { business, client, signedIn, startApp } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

// Four Fridays around the weekend in 2030 when Lisbon puts its clocks forward.
const fridays = {
  weekdays: [5],
  time: '15:00',
  from: '2030-03-22',
  until: '2030-04-12',
  capacity: 8,
};
const everyDay = [1, 2, 3, 4, 5, 6, 7];

async function planner(app: FastifyInstance, timezone = 'Europe/Lisbon') {
  const members = await business(app, prisma);
  const tenantId = members.tenant.id;
  await prisma.tenant.update({ where: { id: tenantId }, data: { timezone } });
  const pkg = await createPackage(prisma, tenantId);
  const url = `/api/tenant/packages/${pkg.id}/slots/repeat`;
  const repeat = async (body: object) => {
    const response = await members.staff.browser.send('POST', url, body);
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ series: SeriesResultDto }>().series;
  };
  const slots = () =>
    prisma.slot.findMany({ where: { packageId: pkg.id }, orderBy: { startsAt: 'asc' } });
  const times = async () => (await slots()).map(({ startsAt }) => startsAt.toISOString());
  const audits = () => prisma.auditLog.findMany({ where: { entityId: pkg.id } });
  return { ...members, tenantId, pkg, url, repeat, slots, times, audits };
}

describe('opening a weekly series of dates', () => {
  it('keeps the local time when the clocks change, and records one change', async () => {
    const { repeat, times, slots, audits, staff, tenantId } = await planner(await startApp());

    expect(await repeat(fridays)).toEqual({ created: 4, skipped: 0 });

    expect(await times()).toEqual([
      '2030-03-22T15:00:00.000Z',
      '2030-03-29T15:00:00.000Z',
      '2030-04-05T14:00:00.000Z',
      '2030-04-12T14:00:00.000Z',
    ]);
    expect((await slots())[0]).toMatchObject({ tenantId, capacity: 8, booked: 0 });
    expect(await audits()).toMatchObject([
      {
        action: 'slot.series_created',
        entityType: 'Package',
        actorUserId: staff.user.id,
        metadata: { ...fridays, created: 4 },
      },
    ]);
  });

  it('leaves dates that exist, and records nothing when none is new', async () => {
    const { repeat, slots, audits } = await planner(await startApp());
    await repeat(fridays);

    expect(await repeat({ ...fridays, capacity: 3 })).toEqual({ created: 0, skipped: 4 });

    expect((await slots()).map(({ capacity }) => capacity)).toEqual([8, 8, 8, 8]);
    expect(await audits()).toHaveLength(1);
  });

  it('opens each date once when the same series arrives twice at once', async () => {
    const { repeat, slots } = await planner(await startApp());

    const [one, other] = await Promise.all([repeat(fridays), repeat(fridays)]);

    expect(one.created + other.created).toBe(4);
    expect(one.skipped + other.skipped).toBe(4);
    expect(await slots()).toHaveLength(4);
  });

  it('opens only what is still to come, and nothing years away', async () => {
    const { repeat, times, audits } = await planner(await startApp(), 'UTC');
    const today = localDate(new Date(), 'UTC');
    const around = { weekdays: everyDay, time: '00:00', capacity: 1 };

    expect(
      await repeat({ ...around, from: addDays(today, -5), until: addDays(today, 5) }),
    ).toEqual({ created: 5, skipped: 6 });
    expect((await times())[0]).toBe(`${addDays(today, 1)}T00:00:00.000Z`);
    expect(await repeat({ ...around, from: '2099-01-01', until: '2099-01-03' })).toEqual({
      created: 0,
      skipped: 3,
    });
    expect(await audits()).toHaveLength(1);
  });

  it('opens a single date as a series of one day', async () => {
    const { repeat, times } = await planner(await startApp(), 'Pacific/Auckland');
    const date = '2030-06-14';

    const series = await repeat({
      weekdays: [weekdayOf(date)],
      time: '09:30',
      from: date,
      until: date,
      capacity: 4,
    });

    expect(series).toEqual({ created: 1, skipped: 0 });
    expect(await times()).toEqual(['2030-06-13T21:30:00.000Z']);
  });

  it('refuses more than 200 dates and writes none', async () => {
    const { staff, url, slots } = await planner(await startApp());
    const rule = { weekdays: everyDay, time: '10:00', capacity: 5, from: '2030-01-01' };

    const response = await staff.browser.send('POST', url, {
      ...rule,
      until: addDays(rule.from, 200),
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: { code: 'BAD_REQUEST', message: 'body: makes more than 200 dates, shorten the range' },
    });
    expect(await slots()).toEqual([]);
    const most = await staff.browser.send('POST', url, { ...rule, until: addDays(rule.from, 199) });
    expect(most.json()).toEqual({ series: { created: 200, skipped: 0 } });
  });

  it("never opens dates on another business's tour", async () => {
    const app = await startApp();
    const a = await planner(app);
    const b = await planner(app);

    const response = await b.owner.browser.send('POST', a.url, fridays);

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Package not found' } });
    expect(await a.slots()).toEqual([]);
    expect(await a.audits()).toEqual([]);
  });

  it('is for members of a business, and takes only known fields', async () => {
    const app = await startApp();
    const { owner, staff, url, tenantId } = await planner(app);
    const admin = await signedIn(app, prisma, 'SUPER_ADMIN', null);
    const status = async (browser: ReturnType<typeof client>, body: object, to = url) =>
      (await browser.send('POST', to, body)).statusCode;

    expect(await status(owner.browser, fridays)).toBe(201);
    expect(await status(client(app), fridays)).toBe(401);
    expect(await status(admin.browser, fridays)).toBe(403);
    expect(await status(staff.browser, { ...fridays, tenantId })).toBe(400);
    expect(await status(staff.browser, fridays, `${url}?x=1`)).toBe(400);
    expect(await status(staff.browser, { ...fridays, weekdays: [] })).toBe(400);
  });
});
