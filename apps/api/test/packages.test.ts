import { randomUUID } from 'node:crypto';
import type { PackageDto } from '@booking/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { createPackageService } from '../src/modules/packages/service.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createPackage } from './factories.js';
import { business, client, noCache, signedIn, startApp } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const url = '/api/tenant/packages';
const forbidden = {
  error: { code: 'FORBIDDEN', message: 'You do not have access to this resource' },
};
const notFound = { error: { code: 'NOT_FOUND', message: 'Package not found' } };

function newPackage() {
  const slug = `safari-${randomUUID()}`.slice(0, 40);
  return { slug, title: 'Safari', description: 'Dunes', priceCents: 12_500 };
}

const row = (id: string) => prisma.package.findUniqueOrThrow({ where: { id } });

const auditOf = (entityId: string) =>
  prisma.auditLog.findMany({ where: { entityId }, orderBy: { id: 'asc' } });

describe('managing packages', () => {
  it('lets an owner create one, which is audited', async () => {
    const { tenant, owner } = await business(await startApp(), prisma);
    const input = newPackage();

    const response = await owner.browser.send('POST', url, input);

    expect(response.statusCode).toBe(201);
    const created = response.json<{ package: PackageDto }>().package;
    expect(created).toEqual({
      ...input,
      id: expect.any(String),
      durationMinutes: null,
      isPublished: false,
      createdAt: expect.any(String),
      photos: [],
    });
    expect((await row(created.id)).tenantId).toBe(tenant.id);
    expect(await auditOf(created.id)).toMatchObject([
      { tenantId: tenant.id, actorUserId: owner.user.id, action: 'package.created' },
    ]);
  });

  it('lets staff read packages but not write them', async () => {
    const { tenant, staff } = await business(await startApp(), prisma);
    const pkg = await createPackage(prisma, tenant.id);

    const list = await staff.browser.get(url);
    expect(list.json<{ packages: PackageDto[] }>().packages.map(({ id }) => id)).toEqual([pkg.id]);
    expect((await staff.browser.get(`${url}/${pkg.id}`)).statusCode).toBe(200);

    for (const response of [
      await staff.browser.send('POST', url, newPackage()),
      await staff.browser.send('PATCH', `${url}/${pkg.id}`, { priceCents: 1 }),
    ]) {
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual(forbidden);
    }
    expect(await prisma.package.count({ where: { tenantId: tenant.id } })).toBe(1);
    expect((await row(pkg.id)).priceCents).toBe(pkg.priceCents);
  });

  it('refuses a slug twice in one business and allows it in another', async () => {
    const app = await startApp();
    const a = await business(app, prisma);
    const b = await business(app, prisma);
    const input = newPackage();
    expect((await a.owner.browser.send('POST', url, input)).statusCode).toBe(201);

    const again = await a.owner.browser.send('POST', url, input);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: { code: 'CONFLICT', message: 'Slug already in use' } });
    expect((await b.owner.browser.send('POST', url, input)).statusCode).toBe(201);
  });

  it('changes only what an update names and audits the field names', async () => {
    const { tenant, owner } = await business(await startApp(), prisma);
    const pkg = await createPackage(prisma, tenant.id);
    await prisma.package.update({ where: { id: pkg.id }, data: { isPublished: true } });

    const response = await owner.browser.send('PATCH', `${url}/${pkg.id}`, { title: 'New title' });

    expect(response.statusCode).toBe(200);
    expect(await row(pkg.id)).toMatchObject({
      title: 'New title',
      isPublished: true,
      priceCents: pkg.priceCents,
    });
    expect(await auditOf(pkg.id)).toMatchObject([
      { action: 'package.updated', actorUserId: owner.user.id, metadata: { fields: ['title'] } },
    ]);
  });

  it('writes nothing when an update changes nothing', async () => {
    const { tenant, owner } = await business(await startApp(), prisma);
    const pkg = await createPackage(prisma, tenant.id);

    const response = await owner.browser.send('PATCH', `${url}/${pkg.id}`, {
      title: pkg.title,
      priceCents: pkg.priceCents,
      durationMinutes: null,
    });

    expect(response.statusCode).toBe(200);
    expect((await row(pkg.id)).updatedAt).toEqual(pkg.updatedAt);
    expect(await auditOf(pkg.id)).toEqual([]);
  });
});

describe('package isolation and input', () => {
  it("answers another business's package like a missing one", async () => {
    const app = await startApp();
    const a = await business(app, prisma);
    const b = await business(app, prisma);
    const pkg = await createPackage(prisma, a.tenant.id);

    for (const response of [
      await b.owner.browser.get(`${url}/${pkg.id}`),
      await b.owner.browser.send('PATCH', `${url}/${pkg.id}`, { title: 'Taken over' }),
      await b.owner.browser.get(`${url}/${randomUUID()}`),
    ]) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(notFound);
    }
    expect((await b.staff.browser.get(url)).json()).toEqual({ packages: [] });
    expect((await row(pkg.id)).title).toBe(pkg.title);
  });

  it('needs a signed-in member of a business', async () => {
    const app = await startApp();
    expect((await client(app).get(url)).statusCode).toBe(401);
    const admin = await signedIn(app, prisma, 'SUPER_ADMIN', null);
    expect((await admin.browser.get(url)).statusCode).toBe(403);
  });

  it('refuses a tenant named in the body or the query', async () => {
    const app = await startApp();
    const { tenant, owner } = await business(app, prisma);

    const body = await owner.browser.send('POST', url, { ...newPackage(), tenantId: tenant.id });
    expect(body.statusCode).toBe(400);
    expect((await owner.browser.get(`${url}?tenantId=${tenant.id}`)).statusCode).toBe(400);
    expect(await prisma.package.count({ where: { tenantId: tenant.id } })).toBe(0);
  });

  it('checks the role in the service, not only on the route', async () => {
    const { tenant, staff } = await business(await startApp(), prisma);
    const service = createPackageService(
      prisma,
      { tenantId: tenant.id, userId: staff.user.id },
      'TENANT_STAFF',
      noCache,
    );

    await expect(
      service.create({ ...newPackage(), durationMinutes: null, isPublished: false }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(await prisma.package.count({ where: { tenantId: tenant.id } })).toBe(0);
  });
});
