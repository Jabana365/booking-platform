import type { BookingConfirmationDto, createBookingSchema } from '@booking/shared';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { TenantScope } from '../../plugins/auth.js';
import { writeAudit } from '../audit/repository.js';
import { LostRace, retryOnLostRace } from '../slots/race.js';
import { SlotRepository } from '../slots/repository.js';
import { slotNotFound } from '../slots/service.js';
import { isDuplicate } from '../tenants/repository.js';
import { newReference } from './reference.js';
import { BookingRepository } from './repository.js';

const noPlaces = () => Object.assign(new Error('Not enough places left'), { statusCode: 409 });

// What a visitor does: no user is behind it, and the price is whatever the package costs now.
export async function createBooking(
  prisma: PrismaClient,
  scope: TenantScope,
  currency: string,
  { slotId, partySize, ...customer }: z.infer<typeof createBookingSchema>,
): Promise<BookingConfirmationDto> {
  const attempt = () =>
    prisma.$transaction(async (tx) => {
      const slots = new SlotRepository(tx, scope);
      const slot = await slots.findBookable(slotId, new Date());
      if (!slot) throw slotNotFound();
      if (slot.capacity - slot.booked < partySize) throw noPlaces();
      if (!(await slots.adjustBooked(slot, partySize))) throw new LostRace();
      const booking = await new BookingRepository(tx, scope).create({
        ...customer,
        slotId,
        partySize,
        reference: newReference(),
        totalCents: slot.package.priceCents * partySize,
        currency,
      });
      await writeAudit(tx, {
        tenantId: scope.tenantId,
        actorUserId: null,
        action: 'booking.created',
        entityType: 'Booking',
        entityId: booking.id,
        metadata: { slotId, partySize },
      });
      return {
        reference: booking.reference,
        status: booking.status,
        packageTitle: slot.package.title,
        startsAt: slot.startsAt.toISOString(),
        partySize,
        totalCents: booking.totalCents,
        currency,
      };
    });

  return retryOnLostRace(() =>
    attempt().catch((error: unknown) => {
      // The only unique value a booking brings is its random reference: draw another.
      throw isDuplicate(error) ? new LostRace() : error;
    }),
  );
}
