import type { createPackageSchema, PackageDto, Role, updatePackageSchema } from '@booking/shared';
import type { z } from 'zod';
import type { Package, PrismaClient } from '../../generated/prisma/client.js';
import { forbidden, type TenantContext } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import { writeAudit } from '../audit/repository.js';
import { isDuplicate } from '../tenants/repository.js';
import { PackageRepository } from './repository.js';

export function toPackageDto({
  id,
  slug,
  title,
  description,
  priceCents,
  durationMinutes,
  isPublished,
  createdAt,
}: Package): PackageDto {
  return {
    id,
    slug,
    title,
    description,
    priceCents,
    durationMinutes,
    isPublished,
    createdAt: createdAt.toISOString(),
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
) {
  const repository = new PackageRepository(prisma, context);
  const changedCatalog = () => cache.forget(`catalog:${context.tenantId}`);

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
      return (await repository.list()).map(toPackageDto);
    },

    async get(id: string): Promise<PackageDto> {
      const found = await repository.find(id);
      if (!found) throw packageNotFound();
      return toPackageDto(found);
    },

    async create(input: z.infer<typeof createPackageSchema>): Promise<PackageDto> {
      requireOwner();
      try {
        const dto = await prisma.$transaction(async (tx) => {
          const created = await new PackageRepository(tx, context).create(input);
          await writeAudit(tx, audit('package.created', created.id));
          return toPackageDto(created);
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
        if (fields.length === 0) return toPackageDto(before);
        const after = await packages.update(id, changes);
        await writeAudit(tx, { ...audit('package.updated', id), metadata: { fields } });
        return toPackageDto(after);
      });
      await changedCatalog();
      return dto;
    },
  };
}
