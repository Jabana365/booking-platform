import type { createSlotSchema, listSlotsQuerySchema, SlotDto } from '@booking/shared';
import type { z } from 'zod';
import { Prisma, type PrismaClient, type Slot } from '../../generated/prisma/client.js';
import type { TenantContext } from '../../plugins/auth.js';
import { writeAudit } from '../audit/repository.js';
import { PackageRepository } from '../packages/repository.js';
import { packageNotFound } from '../packages/service.js';
import { isDuplicate } from '../tenants/repository.js';
import { inTurn, LostRace, retryOnLostRace } from './race.js';
import { SlotRepository } from './repository.js';

const MAX_YEARS_AHEAD = 5;

export function toSlotDto({
  id,
  packageId,
  startsAt,
  capacity,
  booked,
}: Pick<Slot, 'id' | 'packageId' | 'startsAt' | 'capacity' | 'booked'>): SlotDto {
  return { id, packageId, startsAt: startsAt.toISOString(), capacity, booked };
}

export function slotNotFound(): Error {
  return Object.assign(new Error('Slot not found'), { statusCode: 404 });
}

const conflict = (message: string) => Object.assign(new Error(message), { statusCode: 409 });
const hasBookings = () => conflict('This slot has bookings');

function isStillReferenced(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003';
}

function assertBookableTime(startsAt: Date): void {
  const latest = new Date();
  latest.setUTCFullYear(latest.getUTCFullYear() + MAX_YEARS_AHEAD);
  if (startsAt <= new Date() || startsAt > latest) {
    const message = `body.startsAt: must be in the future, at most ${MAX_YEARS_AHEAD} years ahead`;
    throw Object.assign(new Error(message), { statusCode: 400 });
  }
}

export function createSlotService(prisma: PrismaClient, context: TenantContext) {
  const audit = (action: string, entityId: string) => ({
    tenantId: context.tenantId,
    actorUserId: context.userId,
    action,
    entityType: 'Slot',
    entityId,
  });

  async function requirePackage(db: PrismaClient | Prisma.TransactionClient, id: string) {
    if (!(await new PackageRepository(db, context).find(id))) throw packageNotFound();
  }

  return {
    async list(
      packageId: string,
      { from, limit }: z.infer<typeof listSlotsQuerySchema>,
    ): Promise<SlotDto[]> {
      await requirePackage(prisma, packageId);
      const slots = new SlotRepository(prisma, context);
      return (await slots.listForPackage(packageId, from ?? new Date(), limit)).map(toSlotDto);
    },

    async create(
      packageId: string,
      { startsAt, capacity }: z.infer<typeof createSlotSchema>,
    ): Promise<SlotDto> {
      assertBookableTime(startsAt);
      try {
        return await prisma.$transaction(async (tx) => {
          await requirePackage(tx, packageId);
          const slot = await new SlotRepository(tx, context).create({
            packageId,
            startsAt,
            capacity,
          });
          await writeAudit(tx, audit('slot.created', slot.id));
          return toSlotDto(slot);
        });
      } catch (error) {
        if (!isDuplicate(error)) throw error;
        throw conflict('A slot already starts at that time');
      }
    },

    async setCapacity(id: string, capacity: number): Promise<SlotDto> {
      return inTurn(id, () =>
        retryOnLostRace(() =>
          prisma.$transaction(async (tx) => {
            const slots = new SlotRepository(tx, context);
            const slot = await slots.find(id);
            if (!slot) throw slotNotFound();
            if (slot.capacity === capacity) return toSlotDto(slot);
            if (capacity < slot.booked) {
              throw conflict('Capacity cannot be below the places already booked');
            }
            if (!(await slots.setCapacity(slot, capacity))) throw new LostRace();
            const metadata = { from: slot.capacity, to: capacity };
            await writeAudit(tx, { ...audit('slot.capacity_changed', id), metadata });
            return toSlotDto({ ...slot, capacity });
          }),
        ),
      );
    },

    async remove(id: string): Promise<void> {
      try {
        await inTurn(id, () =>
          retryOnLostRace(() =>
            prisma.$transaction(async (tx) => {
              const slots = new SlotRepository(tx, context);
              const slot = await slots.find(id);
              if (!slot) throw slotNotFound();
              if (await slots.hasBookings(id)) throw hasBookings();
              if (!(await slots.remove(slot))) throw new LostRace();
              await writeAudit(tx, audit('slot.deleted', id));
            }),
          ),
        );
      } catch (error) {
        // A booking committed after the check: the foreign key refuses the delete.
        if (!isStillReferenced(error)) throw error;
        throw hasBookings();
      }
    },
  };
}
