// The one lookup made before any tenant is known: the public slug is what names it. Only the public
// storefront may use it, and it reads nothing a visitor may not see besides the id.
import type { PrismaClient } from '../../generated/prisma/client.js';

export function findActiveBusiness(db: PrismaClient, slug: string) {
  return db.tenant.findUnique({
    where: { slug, status: 'ACTIVE' },
    select: {
      id: true,
      slug: true,
      name: true,
      timezone: true,
      currency: true,
      brandColor: true,
      logoUrl: true,
      chargesEnabled: true,
    },
  });
}
