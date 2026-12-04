import type { createTenantSchema, StaffDto, TenantDto, TenantStatus } from '@booking/shared';
import type { z } from 'zod';
import type { PrismaClient, Tenant, User } from '../../generated/prisma/client.js';
import { forbidden, type Principal } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import { writeAudit } from '../audit/repository.js';
import { hashPassword } from '../auth/password.js';
import {
  createTenant,
  createUser,
  findTenant,
  isDuplicate,
  listTenants,
  moveTenantStatus,
  revokeTenantSessions,
} from './repository.js';

// Fields are picked one by one so that nothing else on the record can reach a response.
export function toTenantDto({
  id,
  slug,
  name,
  status,
  contactEmail,
  timezone,
  currency,
  brandColor,
  createdAt,
}: Pick<
  Tenant,
  | 'id'
  | 'slug'
  | 'name'
  | 'status'
  | 'contactEmail'
  | 'timezone'
  | 'currency'
  | 'brandColor'
  | 'createdAt'
>): TenantDto {
  return {
    id,
    slug,
    name,
    status,
    contactEmail,
    timezone,
    currency,
    brandColor,
    createdAt: createdAt.toISOString(),
  };
}

export function toStaffDto({
  id,
  email,
  name,
  role,
  disabledAt,
  createdAt,
}: Pick<User, 'id' | 'email' | 'name' | 'role' | 'disabledAt' | 'createdAt'>): StaffDto {
  const disabled = disabledAt !== null;
  return { id, email, name, role, disabled, createdAt: createdAt.toISOString() };
}

function tenantNotFound(): Error {
  return Object.assign(new Error('Tenant not found'), { statusCode: 404 });
}

export function createTenantService(
  prisma: PrismaClient,
  actor: Principal,
  cache: Pick<Cache, 'forget'>,
) {
  // Everything below reaches across tenants, so it does not rely on the route guard alone.
  if (actor.role !== 'SUPER_ADMIN') throw forbidden();

  return {
    async create({
      owner,
      ...details
    }: z.infer<typeof createTenantSchema>): Promise<{ tenant: TenantDto; owner: StaffDto }> {
      const passwordHash = await hashPassword(owner.password);
      try {
        return await prisma.$transaction(async (tx) => {
          const tenant = await createTenant(tx, details);
          const user = await createUser(tx, {
            tenantId: tenant.id,
            role: 'TENANT_OWNER',
            email: owner.email,
            name: owner.name,
            passwordHash,
          });
          await writeAudit(tx, {
            tenantId: tenant.id,
            actorUserId: actor.userId,
            action: 'tenant.created',
            entityType: 'Tenant',
            entityId: tenant.id,
          });
          return { tenant: toTenantDto(tenant), owner: toStaffDto(user) };
        });
      } catch (error) {
        // One answer for both, whichever constraint the database happened to check first.
        if (!isDuplicate(error)) throw error;
        throw Object.assign(new Error('Slug or email already in use'), { statusCode: 409 });
      }
    },

    async list(): Promise<TenantDto[]> {
      return (await listTenants(prisma)).map(toTenantDto);
    },

    async setStatus(id: string, status: TenantStatus): Promise<TenantDto> {
      const dto = await prisma.$transaction(async (tx) => {
        const before = await findTenant(tx, id);
        if (!before) throw tenantNotFound();
        if (before.status === status || !(await moveTenantStatus(tx, id, before.status, status))) {
          // Nothing changed here, but a concurrent request may have: read what it left.
          return toTenantDto((await findTenant(tx, id)) ?? before);
        }
        if (status === 'SUSPENDED') await revokeTenantSessions(tx, id);
        await writeAudit(tx, {
          tenantId: id,
          actorUserId: actor.userId,
          action: 'tenant.status_changed',
          entityType: 'Tenant',
          entityId: id,
          metadata: { from: before.status, to: status },
        });
        return toTenantDto({ ...before, status });
      });
      await cache.forget(`business:${dto.slug}`);
      return dto;
    },
  };
}
