import type {
  createStaffSchema,
  Role,
  StaffDto,
  TenantDto,
  updateProfileSchema,
} from '@booking/shared';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { forbidden, type TenantContext } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import { writeAudit } from '../audit/repository.js';
import { hashPassword } from '../auth/password.js';
import { isDuplicate } from '../tenants/repository.js';
import { toStaffDto, toTenantDto } from '../tenants/service.js';
import { StaffRepository } from './repository.js';

function staffNotFound(): Error {
  return Object.assign(new Error('Staff user not found'), { statusCode: 404 });
}

export function createStaffService(
  prisma: PrismaClient,
  context: TenantContext,
  role: Role,
  cache: Pick<Cache, 'forget'>,
) {
  const repository = new StaffRepository(prisma, context);

  // Managing accounts does not rely on the route guard alone.
  function requireOwner(): void {
    if (role !== 'TENANT_OWNER') throw forbidden();
  }

  const auditUser = (action: string, entityId: string) => ({
    tenantId: context.tenantId,
    actorUserId: context.userId,
    action,
    entityType: 'User',
    entityId,
  });

  return {
    async tenant(): Promise<TenantDto> {
      return toTenantDto(await repository.findTenant());
    },

    async updateProfile(changes: z.infer<typeof updateProfileSchema>): Promise<TenantDto> {
      requireOwner();
      const dto = await prisma.$transaction(async (tx) => {
        const staff = new StaffRepository(tx, context);
        const before = await staff.findTenant();
        const fields = Object.entries(changes)
          .filter(([key, value]) => before[key as keyof typeof changes] !== value)
          .map(([key]) => key);
        if (fields.length === 0) return toTenantDto(before);
        const after = await staff.updateTenant(changes);
        await writeAudit(tx, {
          tenantId: context.tenantId,
          actorUserId: context.userId,
          action: 'tenant.profile_updated',
          entityType: 'Tenant',
          entityId: context.tenantId,
          metadata: { fields },
        });
        return toTenantDto(after);
      });
      await cache.forget(`business:${dto.slug}`);
      return dto;
    },

    async list(): Promise<StaffDto[]> {
      requireOwner();
      return (await repository.list()).map(toStaffDto);
    },

    async create({ email, name, password }: z.infer<typeof createStaffSchema>): Promise<StaffDto> {
      requireOwner();
      const passwordHash = await hashPassword(password);
      try {
        return await prisma.$transaction(async (tx) => {
          const user = await new StaffRepository(tx, context).create({ email, name, passwordHash });
          await writeAudit(tx, auditUser('staff.created', user.id));
          return toStaffDto(user);
        });
      } catch (error) {
        // Addresses are unique across tenants, and the answer does not say where this one is used.
        if (!isDuplicate(error)) throw error;
        throw Object.assign(new Error('Email already in use'), { statusCode: 409 });
      }
    },

    async setDisabled(id: string, disabled: boolean): Promise<StaffDto> {
      requireOwner();
      return prisma.$transaction(async (tx) => {
        const staff = new StaffRepository(tx, context);
        const changed = await staff.setDisabled(id, disabled);
        const user = await staff.findStaff(id);
        if (!user) throw staffNotFound();
        if (changed) {
          await writeAudit(tx, auditUser(disabled ? 'staff.disabled' : 'staff.enabled', user.id));
        }
        return toStaffDto(user);
      });
    },
  };
}
