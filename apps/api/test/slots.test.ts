import { randomUUID } from 'node:crypto';
import type { SlotDto } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { inTurn, LostRace, retryOnLostRace } from '../src/modules/slots/race.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createBooking, createPackage, createSlot } from './factories.js';
import { business, startApp, whileUncommitted } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const DAY_MS = 24 * 60 * 60 * 1000;
const slotsOf = (packageId: string) => `/api/tenant/packages/${packageId}/slots`;
const slotUrl = (id: string) => `/api/tenant/slots/${id}`;
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();
const conflict = (message: string) => ({ error: { code: 'CONFLICT', message } });
const below = conflict('Capacity cannot be below the places already booked');
const booked = conflict('This slot has bookings');

const row = (id: string) => prisma.slot.findUnique({ where: { id } });
const auditOf = (entityId: string) =>
  prisma.auditLog.findMany({ where: { entityId }, orderBy: { id: 'asc' } });

async function withSlot(app: FastifyInstance, capacity = 5) {
  const members = await business(app, prisma);
  const pkg = await createPackage(prisma, members.tenant.id);
  const slot = await createSlot(prisma, members.tenant.id, pkg.id, capacity);
  return { ...members, pkg, slot };
}

describe('retryOnLostRace', () => {
  const losing = (losses: number) =>
    vi.fn(async () => {
      if (losses-- > 0) throw new LostRace();
      return 'done';
    });

  it('succeeds on the eighth attempt', async () => {
    const attempt = losing(7);
    await expect(retryOnLostRace(attempt)).resolves.toBe('done');
    expect(attempt).toHaveBeenCalledTimes(8);
  });

  it('gives up after eight', async () => {
    const attempt = losing(Infinity);
    await expect(retryOnLostRace(attempt)).rejects.toMatchObject({
      statusCode: 409,
      message: 'This slot is busy, please try again',
    });
    expect(attempt).toHaveBeenCalledTimes(8);
  });

  it('does not retry another error', async () => {
    const attempt = vi.fn(async () => {
      throw new Error('broken');
    });
    await expect(retryOnLostRace(attempt)).rejects.toThrow('broken');
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});

describe('inTurn', () => {
  // Resolves when told to, and records the order in which work began and ended.
  function work(log: string[], name: string) {
    const gate = Promise.withResolvers<string>();
    const run = async () => {
      log.push(`${name} began`);
      const value = await gate.promise;
      log.push(`${name} ended`);
      return value;
    };
    return { run, gate };
  }

  it('runs one at a time per key and side by side across keys', async () => {
    const log: string[] = [];
    const [first, second, other] = [work(log, 'first'), work(log, 'second'), work(log, 'other')];
    const results = [inTurn('a', first.run), inTurn('a', second.run), inTurn('b', other.run)];

    await vi.waitFor(() => expect(log).toEqual(['first began', 'other began']));
    first.gate.resolve('1');
    await vi.waitFor(() => expect(log).toContain('second began'));
    second.gate.resolve('2');
    other.gate.resolve('3');

    await expect(Promise.all(results)).resolves.toEqual(['1', '2', '3']);
  });

  it('lets the next one run after a failure', async () => {
    const failed = inTurn('c', async () => {
      throw new Error('broken');
    });
    const next = inTurn('c', async () => 'fine');

    await expect(failed).rejects.toThrow('broken');
    await expect(next).resolves.toBe('fine');
  });
});

describe('managing slots', () => {
  it('lets staff add a slot, which is audited, and lists upcoming ones in order', async () => {
    const app = await startApp();
    const { tenant, staff } = await business(app, prisma);
    const pkg = await createPackage(prisma, tenant.id);
    await prisma.slot.create({
      data: { tenantId: tenant.id, packageId: pkg.id, startsAt: new Date(0), capacity: 1 },
    });

    const later = await staff.browser.send('POST', slotsOf(pkg.id), {
      startsAt: inDays(2),
      capacity: 8,
    });
    const sooner = await staff.browser.send('POST', slotsOf(pkg.id), {
      startsAt: inDays(1),
      capacity: 4,
    });

    expect(later.statusCode).toBe(201);
    const created = later.json<{ slot: SlotDto }>().slot;
    expect(created).toEqual({
      id: expect.any(String),
      packageId: pkg.id,
      startsAt: expect.any(String),
      capacity: 8,
      booked: 0,
    });
    expect(await auditOf(created.id)).toMatchObject([
      { tenantId: tenant.id, actorUserId: staff.user.id, action: 'slot.created' },
    ]);
    const list = (await staff.browser.get(slotsOf(pkg.id))).json<{ slots: SlotDto[] }>().slots;
    const soonerId = sooner.json<{ slot: SlotDto }>().slot.id;
    expect(list.map(({ id }) => id)).toEqual([soonerId, created.id]);
    const all = await staff.browser.get(`${slotsOf(pkg.id)}?from=1969-01-01T00:00:00Z&limit=1`);
    expect(all.json<{ slots: SlotDto[] }>().slots).toMatchObject([
      { startsAt: new Date(0).toISOString() },
    ]);
  });

  it.each([
    ['in the past', -1],
    ['more than five years ahead', 6 * 366],
  ])('refuses a start %s', async (_case, days) => {
    const { owner, pkg } = await withSlot(await startApp());
    const response = await owner.browser.send('POST', slotsOf(pkg.id), {
      startsAt: inDays(days),
      capacity: 1,
    });
    expect(response.statusCode).toBe(400);
    expect(await prisma.slot.count({ where: { packageId: pkg.id } })).toBe(1);
  });

  it('refuses two slots of one package at the same time', async () => {
    const { owner, pkg } = await withSlot(await startApp());
    const input = { startsAt: inDays(3), capacity: 1 };
    expect((await owner.browser.send('POST', slotsOf(pkg.id), input)).statusCode).toBe(201);

    const again = await owner.browser.send('POST', slotsOf(pkg.id), input);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual(conflict('A slot already starts at that time'));
  });

  it('changes capacity, moving the version on and auditing the change once', async () => {
    const { staff, slot } = await withSlot(await startApp(), 5);

    const response = await staff.browser.send('PATCH', slotUrl(slot.id), { capacity: 9 });
    const repeat = await staff.browser.send('PATCH', slotUrl(slot.id), { capacity: 9 });

    expect(response.statusCode).toBe(200);
    expect(repeat.json()).toEqual(response.json());
    expect(await row(slot.id)).toMatchObject({ capacity: 9, version: 1 });
    expect(await auditOf(slot.id)).toMatchObject([
      { action: 'slot.capacity_changed', metadata: { from: 5, to: 9 } },
    ]);
  });

  it('refuses a capacity below what is booked', async () => {
    const { owner, slot } = await withSlot(await startApp(), 5);
    await prisma.slot.update({ where: { id: slot.id }, data: { booked: 3 } });

    const response = await owner.browser.send('PATCH', slotUrl(slot.id), { capacity: 2 });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual(below);
    expect(await row(slot.id)).toMatchObject({ capacity: 5, booked: 3, version: 0 });
  });

  it('never ends up overbooked when a booking lands while capacity is lowered', async () => {
    const { owner, slot } = await withSlot(await startApp(), 3);

    const { response, waited } = await whileUncommitted(
      prisma,
      (tx) =>
        tx.slot.update({ where: { id: slot.id }, data: { booked: 3, version: { increment: 1 } } }),
      () => owner.browser.send('PATCH', slotUrl(slot.id), { capacity: 2 }),
    );

    expect(waited).toBe(true);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual(below);
    expect(await row(slot.id)).toMatchObject({ capacity: 3, booked: 3 });
  });

  it('deletes a slot nobody has booked', async () => {
    const { staff, slot } = await withSlot(await startApp());

    expect((await staff.browser.send('DELETE', slotUrl(slot.id))).statusCode).toBe(204);

    expect(await row(slot.id)).toBeNull();
    expect(await auditOf(slot.id)).toMatchObject([{ action: 'slot.deleted' }]);
  });

  it('keeps a slot that has any booking, even a cancelled one', async () => {
    const { owner, tenant, slot } = await withSlot(await startApp());
    await createBooking(prisma, tenant.id, slot.id, { status: 'CANCELLED' });

    const response = await owner.browser.send('DELETE', slotUrl(slot.id));

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual(booked);
    expect(await row(slot.id)).not.toBeNull();
  });

  it('answers the same when a booking lands while the slot is being deleted', async () => {
    const { owner, tenant, slot } = await withSlot(await startApp());

    const { response, waited } = await whileUncommitted(
      prisma,
      (tx) => createBooking(tx, tenant.id, slot.id),
      () => owner.browser.send('DELETE', slotUrl(slot.id)),
    );

    expect(waited).toBe(true);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual(booked);
    expect(await row(slot.id)).not.toBeNull();
    expect(await auditOf(slot.id)).toEqual([]);
  });

  it("answers another business's slots like missing ones", async () => {
    const app = await startApp();
    const a = await withSlot(app);
    const b = await business(app, prisma);

    for (const response of [
      await b.owner.browser.get(slotsOf(a.pkg.id)),
      await b.owner.browser.send('POST', slotsOf(a.pkg.id), { startsAt: inDays(1), capacity: 1 }),
      await b.owner.browser.send('PATCH', slotUrl(a.slot.id), { capacity: 1 }),
      await b.owner.browser.send('DELETE', slotUrl(a.slot.id)),
      await b.owner.browser.send('DELETE', slotUrl(randomUUID())),
    ]) {
      expect(response.statusCode).toBe(404);
    }
    expect(await row(a.slot.id)).toMatchObject({ capacity: 5, version: 0 });
    expect(await prisma.slot.count({ where: { packageId: a.pkg.id } })).toBe(1);
  });
});
