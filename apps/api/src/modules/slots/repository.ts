import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { TenantScope } from '../../plugins/auth.js';

// What a caller must have read in order to change a slot.
export interface SlotVersion {
  id: string;
  version: number;
}

// Where a slot stands among departures, which run earliest first by (startsAt, id).
export interface SlotPosition {
  id: string;
  startsAt: Date;
}

export class SlotRepository {
  constructor(
    private readonly db: PrismaClient | Prisma.TransactionClient,
    private readonly scope: TenantScope,
  ) {}

  // Every write names the version it was based on, so it lands only if nobody wrote in between.
  private unchanged({ id, version }: SlotVersion) {
    return { id, tenantId: this.scope.tenantId, version };
  }

  find(id: string) {
    return this.db.slot.findUnique({ where: { id, tenantId: this.scope.tenantId } });
  }

  findPosition(id: string) {
    const select = { id: true, startsAt: true } satisfies Prisma.SlotSelect;
    return this.db.slot.findUnique({ where: { id, tenantId: this.scope.tenantId }, select });
  }

  // Departures from `from` up to but not including `to`.
  listBetween({
    from,
    to,
    after,
    take,
  }: {
    from: Date;
    to: Date;
    after?: SlotPosition;
    take: number;
  }) {
    return this.db.slot.findMany({
      where: {
        tenantId: this.scope.tenantId,
        startsAt: { gte: from, lt: to },
        ...(after && {
          OR: [
            { startsAt: { gt: after.startsAt } },
            { startsAt: after.startsAt, id: { gt: after.id } },
          ],
        }),
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      take,
      include: { package: { select: { title: true } } },
    });
  }

  // Open to the public: still to come, and in a package that is published.
  findBookable(id: string, now: Date) {
    const { tenantId } = this.scope;
    return this.db.slot.findUnique({
      where: { id, tenantId, startsAt: { gt: now }, package: { isPublished: true } },
      select: {
        id: true,
        capacity: true,
        booked: true,
        version: true,
        startsAt: true,
        package: { select: { title: true, priceCents: true } },
      },
    });
  }

  listForPackage(packageId: string, from: Date, limit: number, to?: Date) {
    return this.db.slot.findMany({
      where: { tenantId: this.scope.tenantId, packageId, startsAt: { gte: from, lt: to } },
      orderBy: { startsAt: 'asc' },
      take: limit,
    });
  }

  // The first and the last of a package's dates still to come.
  firstUpcoming(packageId: string, now: Date, { withPlaces }: { withPlaces: boolean }) {
    const { tenantId } = this.scope;
    return this.db.slot.findFirst({
      where: {
        tenantId,
        packageId,
        startsAt: { gt: now },
        ...(withPlaces && { booked: { lt: this.db.slot.fields.capacity } }),
      },
      orderBy: { startsAt: 'asc' },
    });
  }

  lastUpcoming(packageId: string, now: Date) {
    const { tenantId } = this.scope;
    return this.db.slot.findFirst({
      where: { tenantId, packageId, startsAt: { gt: now } },
      orderBy: { startsAt: 'desc' },
    });
  }

  create(data: { packageId: string; startsAt: Date; capacity: number }) {
    const { packageId, startsAt, capacity } = data;
    const { tenantId } = this.scope;
    return this.db.slot.create({ data: { tenantId, packageId, startsAt, capacity } });
  }

  // Dates that exist already are left as they are. Answers how many were new.
  async createMany(packageId: string, startsAt: Date[], capacity: number): Promise<number> {
    const { tenantId } = this.scope;
    const { count } = await this.db.slot.createMany({
      data: startsAt.map((at) => ({ tenantId, packageId, startsAt: at, capacity })),
      skipDuplicates: true,
    });
    return count;
  }

  // These three answer false when the slot has moved on since it was read.
  async setCapacity(slot: SlotVersion, capacity: number): Promise<boolean> {
    const { count } = await this.db.slot.updateMany({
      where: this.unchanged(slot),
      data: { capacity, version: { increment: 1 } },
    });
    return count === 1;
  }

  async adjustBooked(slot: SlotVersion, delta: number): Promise<boolean> {
    const { count } = await this.db.slot.updateMany({
      where: this.unchanged(slot),
      data: { booked: { increment: delta }, version: { increment: 1 } },
    });
    return count === 1;
  }

  async remove(slot: SlotVersion): Promise<boolean> {
    const { count } = await this.db.slot.deleteMany({ where: this.unchanged(slot) });
    return count === 1;
  }

  async hasBookings(slotId: string): Promise<boolean> {
    const { tenantId } = this.scope;
    return (await this.db.booking.count({ where: { tenantId, slotId }, take: 1 })) > 0;
  }
}
