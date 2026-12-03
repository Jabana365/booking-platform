import type {
  AvailabilityDto,
  PublicPackageDto,
  PublicSlotDto,
  StorefrontDto,
} from '@booking/shared';
import type { Package, PrismaClient, Slot } from '../../generated/prisma/client.js';
import { publicScope, type TenantScope } from '../../plugins/auth.js';
import { PackageRepository } from '../packages/repository.js';
import { packageNotFound } from '../packages/service.js';
import { SlotRepository } from '../slots/repository.js';
import { monthOf, monthRange } from '../slots/zone.js';
import { findActiveBusiness } from './repository.js';

const UPCOMING_SLOTS = 200;
const SLOTS_A_MONTH = 1000;

// A suspended business is answered exactly like one that does not exist.
export async function resolveStorefront(
  prisma: PrismaClient,
  slug: string,
): Promise<{ scope: TenantScope; storefront: StorefrontDto }> {
  const business = await findActiveBusiness(prisma, slug);
  if (!business) throw Object.assign(new Error('Business not found'), { statusCode: 404 });
  const { id, ...storefront } = business;
  return { scope: publicScope(id), storefront };
}

// Fields are picked one by one: ids, counts and draft state stay inside.
function toPublicPackage({
  slug,
  title,
  description,
  priceCents,
  durationMinutes,
}: Package): PublicPackageDto {
  return { slug, title, description, priceCents, durationMinutes };
}

function toPublicSlot({ id, startsAt, capacity, booked }: Slot): PublicSlotDto {
  return { id, startsAt: startsAt.toISOString(), remaining: capacity - booked };
}

export function createCatalog(prisma: PrismaClient, scope: TenantScope) {
  const packages = new PackageRepository(prisma, scope);
  const slots = new SlotRepository(prisma, scope);

  async function published(slug: string) {
    const found = await packages.findPublished(slug);
    if (!found) throw packageNotFound();
    return found;
  }

  return {
    async list(): Promise<PublicPackageDto[]> {
      return (await packages.listPublished()).map(toPublicPackage);
    },

    async detail(slug: string): Promise<{ package: PublicPackageDto; slots: PublicSlotDto[] }> {
      const found = await published(slug);
      const upcoming = await slots.listForPackage(found.id, new Date(), UPCOMING_SLOTS);
      return { package: toPublicPackage(found), slots: upcoming.map(toPublicSlot) };
    },

    // One month of a package's dates still to come, in the calendar of the business's zone.
    // Not asked for a month, it opens where a visitor can book.
    async availability(slug: string, zone: string, month?: string): Promise<AvailabilityDto> {
      const { id } = await published(slug);
      const now = new Date();
      const [open, first, last] = await Promise.all([
        slots.firstUpcoming(id, now, { withPlaces: true }),
        slots.firstUpcoming(id, now, { withPlaces: false }),
        slots.lastUpcoming(id, now),
      ]);
      const shown = month ?? monthOf((open ?? first)?.startsAt ?? now, zone);
      const { from, to } = monthRange(shown, zone);
      const rows = await slots.listForPackage(id, from > now ? from : now, SLOTS_A_MONTH, to);
      return {
        month: shown,
        firstMonth: first ? monthOf(first.startsAt, zone) : null,
        lastMonth: last ? monthOf(last.startsAt, zone) : null,
        slots: rows.map(toPublicSlot),
      };
    },
  };
}
