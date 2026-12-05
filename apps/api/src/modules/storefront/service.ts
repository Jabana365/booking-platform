import type {
  AvailabilityDto,
  PublicPackageDto,
  PublicPhotoDto,
  PublicSlotDto,
  StorefrontDto,
} from '@booking/shared';
import type { Package, PrismaClient, Slot } from '../../generated/prisma/client.js';
import { publicScope, type TenantScope } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import type { Storage } from '../../plugins/storage.js';
import { PackageRepository } from '../packages/repository.js';
import { packageNotFound } from '../packages/service.js';
import { PhotoRepository } from '../photos/repository.js';
import { SlotRepository } from '../slots/repository.js';
import { monthOf, monthRange } from '../slots/zone.js';
import { findActiveBusiness } from './repository.js';

const UPCOMING_SLOTS = 200;
const SLOTS_A_MONTH = 1000;

type Business = Awaited<ReturnType<typeof findActiveBusiness>>;

// A suspended business is answered exactly like one that does not exist. Visitors pay only where
// the platform takes payments at all and Stripe lets the business take charges.
function storefrontOf(
  business: Business,
  paymentsOn: boolean,
): { scope: TenantScope; storefront: StorefrontDto } {
  if (!business) throw Object.assign(new Error('Business not found'), { statusCode: 404 });
  // Field by field: whatever else is read about the business stays inside.
  const { id, slug, name, timezone, currency, brandColor, logoUrl, chargesEnabled } = business;
  // A profile kept by the release before has no chargesEnabled, and takes no payment.
  const paysOnline = paymentsOn && chargesEnabled === true;
  return {
    scope: publicScope(id),
    storefront: { slug, name, timezone, currency, brandColor, logoUrl, paysOnline },
  };
}

// For taking a booking or a question: a business suspended a moment ago takes none, whatever a
// cache still says.
export async function resolveStorefront(prisma: PrismaClient, slug: string, paymentsOn: boolean) {
  return storefrontOf(await findActiveBusiness(prisma, slug), paymentsOn);
}

// For showing a page.
export async function showStorefront(
  prisma: PrismaClient,
  cache: Cache,
  slug: string,
  paymentsOn: boolean,
) {
  return storefrontOf(
    await cache.read(`business:${slug}`, 'profile', () => findActiveBusiness(prisma, slug)),
    paymentsOn,
  );
}

// Fields are picked one by one: ids, counts and draft state stay inside.
function toPublicPackage(
  { slug, title, description, priceCents, durationMinutes }: Package,
  photos: PublicPhotoDto[],
): PublicPackageDto {
  return { slug, title, description, priceCents, durationMinutes, photos };
}

function toPublicSlot({ id, startsAt, capacity, booked }: Slot): PublicSlotDto {
  return { id, startsAt: startsAt.toISOString(), remaining: capacity - booked };
}

// Tours may come from the cache. Dates and places left are always read from the database.
// Raise the version whenever what is kept changes shape, so that values kept by the release before
// are never read; they expire on their own.
export const catalogGroup = (tenantId: string) => `catalog:v2:${tenantId}`;

export function createCatalog(
  prisma: PrismaClient,
  scope: TenantScope,
  cache: Cache,
  storage: Storage | null,
) {
  const packages = new PackageRepository(prisma, scope);
  const photos = new PhotoRepository(prisma, scope);

  // Photos are public like the rest of a tour, so they are cached with it. Without storage settings
  // no address can be given, so none is shown.
  async function shown(rows: Package[]): Promise<PublicPackageDto[]> {
    const store = storage;
    if (store === null || rows.length === 0) return rows.map((row) => toPublicPackage(row, []));
    const all = await photos.listShown(rows.map(({ id }) => id));
    return rows.map((row) =>
      toPublicPackage(
        row,
        all
          .filter((photo) => photo.packageId === row.id)
          .map(({ key, description }) => ({ url: store.publicUrl(key), description })),
      ),
    );
  }
  const slots = new SlotRepository(prisma, scope);
  const group = catalogGroup(scope.tenantId);

  async function published(slug: string) {
    const found = await cache.read(group, `package:${slug}`, async () => {
      const row = await packages.findPublished(slug);
      return row && { id: row.id, shown: (await shown([row]))[0] as PublicPackageDto };
    });
    if (!found) throw packageNotFound();
    return found;
  }

  return {
    async list(): Promise<PublicPackageDto[]> {
      const listed = await cache.read(group, 'list', async () =>
        shown(await packages.listPublished()),
      );
      return listed ?? [];
    },

    async detail(slug: string): Promise<{ package: PublicPackageDto; slots: PublicSlotDto[] }> {
      const { id, shown } = await published(slug);
      const upcoming = await slots.listForPackage(id, new Date(), UPCOMING_SLOTS);
      return { package: shown, slots: upcoming.map(toPublicSlot) };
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
