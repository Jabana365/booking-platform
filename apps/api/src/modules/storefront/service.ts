import type { PublicPackageDto, PublicSlotDto, StorefrontDto } from '@booking/shared';
import type { Package, PrismaClient, Slot } from '../../generated/prisma/client.js';
import { publicScope, type TenantScope } from '../../plugins/auth.js';
import { PackageRepository } from '../packages/repository.js';
import { packageNotFound } from '../packages/service.js';
import { SlotRepository } from '../slots/repository.js';
import { findActiveBusiness } from './repository.js';

const UPCOMING_SLOTS = 200;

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

  return {
    async list(): Promise<PublicPackageDto[]> {
      return (await packages.listPublished()).map(toPublicPackage);
    },

    async detail(slug: string): Promise<{ package: PublicPackageDto; slots: PublicSlotDto[] }> {
      const found = await packages.findPublished(slug);
      if (!found) throw packageNotFound();
      const slots = new SlotRepository(prisma, scope);
      const upcoming = await slots.listForPackage(found.id, new Date(), UPCOMING_SLOTS);
      return { package: toPublicPackage(found), slots: upcoming.map(toPublicSlot) };
    },
  };
}
