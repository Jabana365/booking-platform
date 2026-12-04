import type { TenantDto } from '@booking/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrisma } from '../src/plugins/prisma.js';
import { business, startApp } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const url = '/api/tenant';

const row = (id: string) => prisma.tenant.findUniqueOrThrow({ where: { id } });
// Signing in is audited under the same tenant, against the session.
const auditOf = (tenantId: string) =>
  prisma.auditLog.findMany({ where: { tenantId, entityType: 'Tenant' }, orderBy: { id: 'asc' } });

describe('editing the business profile', () => {
  it('lets an owner change it and audits the field names only', async () => {
    const { tenant, owner } = await business(await startApp(), prisma);

    const response = await owner.browser.send('PATCH', url, {
      name: 'Dune Riders',
      brandColor: '#AA5500',
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ tenant: TenantDto }>().tenant).toMatchObject({
      id: tenant.id,
      name: 'Dune Riders',
      brandColor: '#aa5500',
    });
    const [entry, ...rest] = await auditOf(tenant.id);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      action: 'tenant.profile_updated',
      actorUserId: owner.user.id,
      entityId: tenant.id,
      metadata: { fields: ['name', 'brandColor'] },
    });
  });

  it('clears the brand colour and writes nothing for a repeat', async () => {
    const { tenant, owner } = await business(await startApp(), prisma);
    await prisma.tenant.update({ where: { id: tenant.id }, data: { brandColor: '#000000' } });

    expect((await owner.browser.send('PATCH', url, { brandColor: null })).statusCode).toBe(200);
    const repeat = await owner.browser.send('PATCH', url, { brandColor: null, name: tenant.name });

    expect(repeat.statusCode).toBe(200);
    expect((await row(tenant.id)).brandColor).toBeNull();
    expect(await auditOf(tenant.id)).toHaveLength(1);
  });

  it('is closed to staff', async () => {
    const { tenant, staff } = await business(await startApp(), prisma);

    expect((await staff.browser.send('PATCH', url, { name: 'Mine now' })).statusCode).toBe(403);
    expect((await row(tenant.id)).name).toBe(tenant.name);
  });

  it.each(['slug', 'status', 'currency', 'timezone', 'tenantId'])(
    'refuses to change %s',
    async (key) => {
      const { tenant, owner } = await business(await startApp(), prisma);

      const response = await owner.browser.send('PATCH', url, { name: 'X', [key]: 'EUR' });

      expect(response.statusCode).toBe(400);
      expect(await row(tenant.id)).toEqual(tenant);
    },
  );

  it('touches only the caller business', async () => {
    const app = await startApp();
    const a = await business(app, prisma);
    const b = await business(app, prisma);

    await b.owner.browser.send('PATCH', url, { name: 'Only B' });

    expect((await row(a.tenant.id)).name).toBe(a.tenant.name);
    expect(await auditOf(a.tenant.id)).toEqual([]);
  });
});
