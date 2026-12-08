import type {
  createPackageSchema,
  PackageDto,
  PhotoDto,
  Role,
  updatePackageSchema,
} from '@booking/shared';
import type { z } from 'zod';
import type { Package, PrismaClient } from '../../generated/prisma/client.js';
import { forbidden, type TenantContext } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import type { Storage } from '../../plugins/storage.js';
import { writeAudit } from '../audit/repository.js';
import { PhotoRepository } from '../photos/repository.js';
import { toPhotoDto } from '../photos/service.js';
import { catalogGroup } from '../storefront/service.js';
import { isDuplicate } from '../tenants/repository.js';
import { PackageRepository } from './repository.js';

export function toPackageDto(
  { id, slug, title, description, priceCents, durationMinutes, isPublished, createdAt }: Package,
  photos: PhotoDto[],
): PackageDto {
  return {
    id,
    slug,
    title,
    description,
    priceCents,
    durationMinutes,
    isPublished,
    createdAt: createdAt.toISOString(),
    photos,
  };
}

export function packageNotFound(): Error {
  return Object.assign(new Error('Package not found'), { statusCode: 404 });
}

export function createPackageService(
  prisma: PrismaClient,
  context: TenantContext,
  role: Role,
  cache: Pick<Cache, 'forget'>,
  storage: Storage | null = null,
) {
  const repository = new PackageRepository(prisma, context);

  // Without storage settings no address can be given, so no photo is shown.
  async function withPhotos(packages: Package[]): Promise<PackageDto[]> {
    const store = storage;
    if (store === null || packages.length === 0) return packages.map((found) => toPackageDto(found, []));
    const shown = await new PhotoRepository(prisma, context).listShown(packages.map(({ id }) => id));
    return packages.map((found) =>
      toPackageDto(
        found,
        shown.filter((photo) => photo.packageId === found.id).map((photo) => toPhotoDto(store, photo)),
      ),
    );
  }
  const one = async (found: Package) => (await withPhotos([found]))[0] as PackageDto;
  const changedCatalog = () => cache.forget(catalogGroup(context.tenantId));

  // Prices and publishing do not rely on the route guard alone.
  function requireOwner(): void {
    if (role !== 'TENANT_OWNER') throw forbidden();
  }

  const audit = (action: string, entityId: string) => ({
    tenantId: context.tenantId,
    actorUserId: context.userId,
    action,
    entityType: 'Package',
    entityId,
  });

  return {
    async list(): Promise<PackageDto[]> {
      return withPhotos(await repository.list());
    },

    async get(id: string): Promise<PackageDto> {
      const found = await repository.find(id);
      if (!found) throw packageNotFound();
      return one(found);
    },

    async create(input: z.infer<typeof createPackageSchema>): Promise<PackageDto> {
      requireOwner();
      try {
        const dto = await prisma.$transaction(async (tx) => {
          const created = await new PackageRepository(tx, context).create(input);
          await writeAudit(tx, audit('package.created', created.id));
          return toPackageDto(created, []);
        });
        await changedCatalog();
        return dto;
      } catch (error) {
        if (!isDuplicate(error)) throw error;
        throw Object.assign(new Error('Slug already in use'), { statusCode: 409 });
      }
    },

    async update(id: string, changes: z.infer<typeof updatePackageSchema>): Promise<PackageDto> {
      requireOwner();
      const dto = await prisma.$transaction(async (tx) => {
        const packages = new PackageRepository(tx, context);
        const before = await packages.find(id);
        if (!before) throw packageNotFound();
        const fields = Object.entries(changes)
          .filter(([key, value]) => before[key as keyof typeof changes] !== value)
          .map(([key]) => key);
        if (fields.length === 0) return before;
        const after = await packages.update(id, changes);
        await writeAudit(tx, { ...audit('package.updated', id), metadata: { fields } });
        return after;
      });
      await changedCatalog();
      return one(dto);
    },
  };
}
