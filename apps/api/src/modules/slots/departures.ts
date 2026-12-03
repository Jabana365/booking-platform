import type { DepartureListDto, listDeparturesQuerySchema } from '@booking/shared';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { TenantContext } from '../../plugins/auth.js';
import { BookingRepository } from '../bookings/repository.js';
import { toBookingDto } from '../bookings/service.js';
import { StaffRepository } from '../staff/repository.js';
import { SlotRepository } from './repository.js';
import { toSlotDto } from './service.js';
import { addDays, dayStart, localDate } from './zone.js';

// Who is coming, departure by departure, for a stretch of the business's own days.
export async function listDepartures(
  prisma: PrismaClient,
  context: TenantContext,
  { from, days, cursor, limit }: z.infer<typeof listDeparturesQuerySchema>,
): Promise<DepartureListDto> {
  const slots = new SlotRepository(prisma, context);
  const { timezone } = await new StaffRepository(prisma, context).findTenant();
  // Looked up within the tenant, so that another tenant's id says nothing about its slots.
  const after = cursor === undefined ? undefined : await slots.findPosition(cursor);
  if (after === null) throw Object.assign(new Error('Unknown cursor'), { statusCode: 400 });

  const today = localDate(new Date(), timezone);
  const first = from ?? today;
  // One departure more than asked for shows whether there is a next page.
  const rows = await slots.listBetween({
    from: dayStart(first, timezone),
    to: dayStart(addDays(first, days), timezone),
    after,
    take: limit + 1,
  });
  const page = rows.slice(0, limit);
  const bookings = new BookingRepository(prisma, context);
  const parties = await bookings.listForSlots(page.map(({ id }) => id));
  const coming = Map.groupBy(parties.map(toBookingDto), ({ slot }) => slot.id);

  return {
    timezone,
    today,
    from: first,
    departures: page.map((slot) => ({
      date: localDate(slot.startsAt, timezone),
      slot: { ...toSlotDto(slot), packageTitle: slot.package.title },
      bookings: coming.get(slot.id) ?? [],
    })),
    nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
  };
}
