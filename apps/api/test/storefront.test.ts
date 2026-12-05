import { randomUUID } from 'node:crypto';
import type { PublicPackageDto, PublicSlotDto, StorefrontDto } from '@booking/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { publicScope } from '../src/plugins/auth.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createPackage, createSlot, createTenant } from './factories.js';
import { business, startApp } from './helpers.js';
import { testDatabaseUrl, testStorage } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const base = (slug: string) => `/api/t/${slug}`;
const noBusiness = { error: { code: 'NOT_FOUND', message: 'Business not found' } };
const noPackage = { error: { code: 'NOT_FOUND', message: 'Package not found' } };

async function shop() {
  const tenant = await createTenant(prisma);
  const pkg = await createPackage(prisma, tenant.id, 'safari', true);
  return { tenant, pkg };
}

const everyRoute = (slug: string) => [
  base(slug),
  `${base(slug)}/packages`,
  `${base(slug)}/packages/safari`,
];

async function photo(
  tenantId: string,
  packageId: string,
  description: string,
  position: number,
  confirmed = true,
) {
  const key = `tenants/${tenantId}/tours/${packageId}/${randomUUID()}.jpg`;
  await prisma.tourPhoto.create({
    data: {
      tenantId,
      packageId,
      key,
      contentType: 'image/jpeg',
      bytes: 64,
      description,
      position,
      confirmedAt: confirmed ? new Date() : null,
    },
  });
  return { url: `${testStorage.MEDIA_BASE_URL}/${key}`, description };
}

describe('publicScope', () => {
  // Prisma drops a filter whose value is undefined, which would open every tenant.
  it.each([undefined, null, ''])('refuses %j', (value) => {
    expect(() => publicScope(value)).toThrow('A public scope needs a tenant');
  });

  it('carries the tenant it was given', () => {
    expect(publicScope('abc')).toEqual({ tenantId: 'abc' });
  });
});

describe('the public storefront', () => {
  it('shows the business and nothing private about it', async () => {
    const app = await startApp();
    const { tenant } = await shop();
    await prisma.tenant.update({ where: { id: tenant.id }, data: { brandColor: '#112233' } });

    const response = await app.inject({ url: base(tenant.slug) });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ storefront: StorefrontDto }>()).toEqual({
      storefront: {
        slug: tenant.slug,
        name: tenant.name,
        timezone: 'UTC',
        currency: 'USD',
        brandColor: '#112233',
        logoUrl: null,
        paysOnline: false,
      },
    });
  });

  it('answers an unknown and a suspended business alike, on every route', async () => {
    const app = await startApp();
    const { tenant } = await shop();
    await prisma.tenant.update({ where: { id: tenant.id }, data: { status: 'SUSPENDED' } });

    const unknown = `t-${randomUUID()}`.slice(0, 40);
    for (const url of [...everyRoute(tenant.slug), ...everyRoute(unknown)]) {
      const response = await app.inject({ url });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(noBusiness);
    }
  });

  it('lists published packages only', async () => {
    const app = await startApp();
    const { tenant, pkg } = await shop();
    const hidden = await createPackage(prisma, tenant.id, 'hidden');

    const list = await app.inject({ url: `${base(tenant.slug)}/packages` });

    expect(list.json<{ packages: PublicPackageDto[] }>().packages).toEqual([
      {
        slug: pkg.slug,
        title: pkg.title,
        description: pkg.description,
        priceCents: pkg.priceCents,
        durationMinutes: null,
        photos: [],
      },
    ]);
    for (const slug of [hidden.slug, 'no-such-package']) {
      const response = await app.inject({ url: `${base(tenant.slug)}/packages/${slug}` });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(noPackage);
    }
  });

  it('shows upcoming slots as places left', async () => {
    const app = await startApp();
    const { tenant, pkg } = await shop();
    const slot = await createSlot(prisma, tenant.id, pkg.id, 6);
    await prisma.slot.update({ where: { id: slot.id }, data: { booked: 2 } });
    await prisma.slot.create({
      data: { tenantId: tenant.id, packageId: pkg.id, startsAt: new Date(0), capacity: 1 },
    });

    const response = await app.inject({ url: `${base(tenant.slug)}/packages/safari` });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ slots: PublicSlotDto[] }>().slots).toEqual([
      { id: slot.id, startsAt: slot.startsAt.toISOString(), remaining: 4 },
    ]);
  });

  it('keeps two businesses with the same package slug apart', async () => {
    const app = await startApp();
    const a = await shop();
    const b = await shop();
    await prisma.package.update({ where: { id: b.pkg.id }, data: { title: 'Only B' } });
    const only = await createPackage(prisma, a.tenant.id, 'only-a', true);

    const fromB = await app.inject({ url: `${base(b.tenant.slug)}/packages/safari` });
    expect(fromB.json()).toMatchObject({ package: { title: 'Only B' } });
    const crossed = await app.inject({ url: `${base(b.tenant.slug)}/packages/${only.slug}` });
    expect(crossed.statusCode).toBe(404);
  });

  it("is not changed by another business's session", async () => {
    const app = await startApp();
    const { tenant } = await shop();
    const other = await business(app, prisma);

    const signedInAnswer = await other.owner.browser.get(`${base(tenant.slug)}/packages`);

    const anonymous = await app.inject({ url: `${base(tenant.slug)}/packages` });
    expect(signedInAnswer.json()).toEqual(anonymous.json());
  });

  it('refuses a malformed slug and unknown query keys', async () => {
    const app = await startApp();
    const { tenant } = await shop();

    expect((await app.inject({ url: base('Bad_Slug') })).statusCode).toBe(400);
    for (const url of everyRoute(tenant.slug)) {
      expect((await app.inject({ url: `${url}?tenantId=${tenant.id}` })).statusCode).toBe(400);
    }
  });

  describe('photos', () => {
    const photosOf = async (app: Awaited<ReturnType<typeof startApp>>, slug: string) => {
      const list = await app.inject({ url: `${base(slug)}/packages` });
      const detail = await app.inject({ url: `${base(slug)}/packages/safari` });
      return {
        list: list.json<{ packages: PublicPackageDto[] }>().packages.map((one) => one.photos),
        detail: detail.json<{ package: PublicPackageDto }>().package.photos,
      };
    };

    it('a published tour lists its confirmed photos in order, with public addresses', async () => {
      const app = await startApp(testStorage);
      const { tenant, pkg } = await shop();
      const second = await photo(tenant.id, pkg.id, 'Camels', 1);
      const first = await photo(tenant.id, pkg.id, 'Dunes', 0);

      expect(await photosOf(app, tenant.slug)).toEqual({
        list: [[first, second]],
        detail: [first, second],
      });
    });

    it('never shows an upload not yet confirmed', async () => {
      const app = await startApp(testStorage);
      const { tenant, pkg } = await shop();
      const shown = await photo(tenant.id, pkg.id, 'Dunes', 0);
      await photo(tenant.id, pkg.id, 'Still uploading', 0, false);

      expect(await photosOf(app, tenant.slug)).toEqual({ list: [[shown]], detail: [shown] });
    });

    it("never shows another business's photos", async () => {
      const app = await startApp(testStorage);
      const mine = await shop();
      const theirs = await shop();
      await photo(theirs.tenant.id, theirs.pkg.id, 'Theirs', 0);

      expect(await photosOf(app, mine.tenant.slug)).toEqual({ list: [[]], detail: [] });
    });

    it('shows none without storage settings', async () => {
      const app = await startApp();
      const { tenant, pkg } = await shop();
      await photo(tenant.id, pkg.id, 'Dunes', 0);

      expect(await photosOf(app, tenant.slug)).toEqual({ list: [[]], detail: [] });
    });
  });
});
