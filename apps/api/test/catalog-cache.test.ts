import { randomUUID } from 'node:crypto';
import type {
  AvailabilityDto,
  PackageDto,
  PhotoDto,
  PhotoUploadDto,
  PublicPackageDto,
  PublicSlotDto,
} from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { createCache } from '../src/plugins/cache.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createRedis } from '../src/plugins/redis.js';
import { createPackage, createSlot } from './factories.js';
import { business, client, signedIn, startApp, uploadThrough } from './helpers.js';
import { testDatabaseUrl, testRedisUrl, testStorage } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
const redis = createRedis(testRedisUrl);
afterAll(async () => {
  await prisma.$disconnect();
  redis.disconnect();
});

const base = (slug: string) => `/api/t/${slug}`;
const tour = (slug: string) => `${base(slug)}/packages/safari`;
const pages = (slug: string) => [base(slug), `${base(slug)}/packages`, tour(slug)];

async function shop(app: FastifyInstance) {
  const members = await business(app, prisma);
  const pkg = await createPackage(prisma, members.tenant.id, 'safari', true);
  const slot = await createSlot(prisma, members.tenant.id, pkg.id, 5);
  return { ...members, pkg, slot };
}

const read = async <T>(app: FastifyInstance, url: string) => {
  const response = await app.inject({ url });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<T>();
};
const nameOf = async (app: FastifyInstance, slug: string) =>
  (await read<{ storefront: { name: string; brandColor: string | null } }>(app, base(slug)))
    .storefront;
const listed = async (app: FastifyInstance, slug: string) =>
  (await read<{ packages: { slug: string; priceCents: number }[] }>(app, `${base(slug)}/packages`))
    .packages;
const detail = (app: FastifyInstance, slug: string) =>
  read<{ package: { title: string; priceCents: number }; slots: PublicSlotDto[] }>(app, tour(slug));
const status = async (app: FastifyInstance, url: string) => (await app.inject({ url })).statusCode;

describe('the public catalog', () => {
  it('shows a photo added, described, reordered or removed through the app at once', async () => {
    const app = await startApp(testStorage);
    const { tenant, owner, pkg } = await shop(app);
    for (const url of pages(tenant.slug)) await read(app, url);
    const photosUrl = `/api/tenant/packages/${pkg.id}/photos`;
    const shown = async () => {
      const list = await read<{ packages: PublicPackageDto[] }>(app, `${base(tenant.slug)}/packages`);
      const one = await read<{ package: PublicPackageDto }>(app, tour(tenant.slug));
      const descriptions = one.package.photos.map((photo) => photo.description);
      expect(list.packages[0]?.photos.map((photo) => photo.description)).toEqual(descriptions);
      return descriptions;
    };
    const add = async (description: string) => {
      const created = await owner.browser.send('POST', photosUrl, {
        contentType: 'image/jpeg',
        bytes: 3,
        description,
      });
      const { photo, upload } = created.json<PhotoUploadDto>();
      await uploadThrough(upload, Buffer.from([1, 2, 3]));
      const done = await owner.browser.send('POST', `${photosUrl}/${photo.id}/confirm`);
      return done.json<{ photo: PhotoDto }>().photo;
    };

    const first = await add('Dunes');
    const second = await add('Camels');
    expect(await shown()).toEqual(['Dunes', 'Camels']);

    await owner.browser.send('PATCH', `${photosUrl}/${first.id}`, { description: 'Red dunes' });
    expect(await shown()).toEqual(['Red dunes', 'Camels']);

    await owner.browser.send('PUT', `${photosUrl}/order`, { ids: [second.id, first.id] });
    expect(await shown()).toEqual(['Camels', 'Red dunes']);

    await owner.browser.send('DELETE', `${photosUrl}/${second.id}`);
    expect(await shown()).toEqual(['Red dunes']);
  });

  // What shows that anything is cached at all: nothing in the app made these changes.
  // A release that changes what is kept must not be handed what the one before it kept.
  it('never serves a tour kept by the release before photos', async () => {
    const app = await startApp(testStorage);
    const { tenant } = await shop(app);
    const before = createCache(redis, 300, () => undefined);
    await before.read(`catalog:${tenant.id}`, 'list', async () => [{ slug: 'safari', title: 'Kept' }]);

    const packages = await listed(app, tenant.slug);

    expect(packages).toMatchObject([{ slug: 'safari', photos: [] }]);
  });

  it('is not read from the database again for the next visitor', async () => {
    const app = await startApp();
    const { tenant, pkg } = await shop(app);
    for (const url of pages(tenant.slug)) await read(app, url);

    await prisma.tenant.update({ where: { id: tenant.id }, data: { name: 'Changed behind' } });
    await prisma.package.update({ where: { id: pkg.id }, data: { title: 'Changed behind' } });

    expect((await nameOf(app, tenant.slug)).name).toBe(tenant.name);
    expect(await listed(app, tenant.slug)).toMatchObject([{ slug: 'safari' }]);
    expect((await detail(app, tenant.slug)).package.title).toBe('Desert tour');
  });

  it('shows a tour created, published, repriced or taken down through the app at once', async () => {
    const app = await startApp();
    const { tenant, owner, pkg } = await shop(app);
    for (const url of pages(tenant.slug)) await read(app, url);
    const edit = async (id: string, changes: object) => {
      const done = await owner.browser.send('PATCH', `/api/tenant/packages/${id}`, changes);
      expect(done.statusCode, done.body).toBe(200);
    };

    const created = await owner.browser.send('POST', '/api/tenant/packages', {
      slug: 'dunes',
      title: 'Dunes',
      description: 'An evening',
      priceCents: 900,
      isPublished: true,
    });
    expect(created.statusCode, created.body).toBe(201);
    expect((await listed(app, tenant.slug)).map((one) => one.slug).sort()).toEqual([
      'dunes',
      'safari',
    ]);

    await edit(pkg.id, { priceCents: 7700 });
    expect((await detail(app, tenant.slug)).package.priceCents).toBe(7700);
    expect(await listed(app, tenant.slug)).toContainEqual(
      expect.objectContaining({ slug: 'safari', priceCents: 7700 }),
    );

    await edit(pkg.id, { isPublished: false });
    expect(await status(app, tour(tenant.slug))).toBe(404);
    expect(await status(app, `${tour(tenant.slug)}/availability`)).toBe(404);
    expect((await listed(app, tenant.slug)).map((one) => one.slug)).toEqual(['dunes']);

    await edit(pkg.id, { isPublished: true });
    expect(await status(app, tour(tenant.slug))).toBe(200);
    const id = created.json<{ package: PackageDto }>().package.id;
    await edit(id, { isPublished: false });
    expect((await listed(app, tenant.slug)).map((one) => one.slug)).toEqual(['safari']);
  });

  it('shows a new brand colour at once, and a suspension and its end', async () => {
    const app = await startApp();
    const { tenant, owner } = await shop(app);
    const admin = await signedIn(app, prisma, 'SUPER_ADMIN', null);
    for (const url of pages(tenant.slug)) await read(app, url);
    const move = async (to: string) => {
      const done = await admin.browser.send('PATCH', `/api/admin/tenants/${tenant.id}`, {
        status: to,
      });
      expect(done.statusCode, done.body).toBe(200);
    };

    const profile = await owner.browser.send('PATCH', '/api/tenant', { brandColor: '#445566' });
    expect(profile.statusCode, profile.body).toBe(200);
    expect((await nameOf(app, tenant.slug)).brandColor).toBe('#445566');

    await move('SUSPENDED');
    for (const url of pages(tenant.slug)) expect(await status(app, url), url).toBe(404);

    await move('ACTIVE');
    for (const url of pages(tenant.slug)) expect(await status(app, url), url).toBe(200);
  });

  it('never keeps the places left', async () => {
    const app = await startApp();
    const { tenant, owner, slot } = await shop(app);
    const left = async () => {
      const month = slot.startsAt.toISOString().slice(0, 7);
      const calendar = await read<AvailabilityDto>(
        app,
        `${tour(tenant.slug)}/availability?month=${month}`,
      );
      const listedNow = (await detail(app, tenant.slug)).slots;
      expect(calendar.slots).toEqual(listedNow);
      return listedNow[0]?.remaining;
    };
    expect(await left()).toBe(5);

    const booked = await client(app).send('POST', `${base(tenant.slug)}/bookings`, {
      slotId: slot.id,
      partySize: 2,
      customerName: 'Amal Traveller',
      customerEmail: 'amal@example.com',
    });
    expect(booked.statusCode, booked.body).toBe(201);
    expect(await left()).toBe(3);

    const { id } = await prisma.booking.findFirstOrThrow({ where: { tenantId: tenant.id } });
    const cancelled = await owner.browser.send('PATCH', `/api/tenant/bookings/${id}`, {
      status: 'CANCELLED',
    });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(await left()).toBe(5);

    const resized = await owner.browser.send('PATCH', `/api/tenant/slots/${slot.id}`, {
      capacity: 9,
    });
    expect(resized.statusCode, resized.body).toBe(200);
    expect(await left()).toBe(9);
  });

  it('takes no booking or question for a business suspended while a page of it is still kept', async () => {
    const app = await startApp();
    const { tenant, slot } = await shop(app);
    await read(app, base(tenant.slug));
    // As when Redis misses the news: nothing tells the cache.
    await prisma.tenant.update({ where: { id: tenant.id }, data: { status: 'SUSPENDED' } });

    const visitor = client(app);
    const booking = await visitor.send('POST', `${base(tenant.slug)}/bookings`, {
      slotId: slot.id,
      partySize: 1,
      customerName: 'Amal Traveller',
      customerEmail: 'amal@example.com',
    });
    const question = await visitor.send('POST', `${base(tenant.slug)}/inquiries`, {
      name: 'Amal',
      email: 'amal@example.com',
      message: 'Is there water?',
    });

    expect([booking.statusCode, question.statusCode]).toEqual([404, 404]);
    expect(await prisma.booking.count({ where: { tenantId: tenant.id } })).toBe(0);
    expect(await prisma.inquiry.count({ where: { tenantId: tenant.id } })).toBe(0);
  });

  it('keeps two businesses with a tour of the same name apart', async () => {
    const app = await startApp();
    const [a, b] = [await shop(app), await shop(app)];
    await prisma.package.update({ where: { id: b.pkg.id }, data: { title: 'The other safari' } });

    for (let visit = 0; visit < 2; visit += 1) {
      expect((await detail(app, a.tenant.slug)).package.title).toBe('Desert tour');
      expect((await detail(app, b.tenant.slug)).package.title).toBe('The other safari');
      expect((await detail(app, a.tenant.slug)).slots.map((slot) => slot.id)).toEqual([a.slot.id]);
      expect((await detail(app, b.tenant.slug)).slots.map((slot) => slot.id)).toEqual([b.slot.id]);
    }
  });

  it('says no more from the cache than it did from the database', async () => {
    const app = await startApp();
    const { tenant, pkg } = await shop(app);

    for (const url of pages(tenant.slug)) {
      const first = await read(app, url);
      const second = await read(app, url);
      expect(second).toEqual(first);
      const text = JSON.stringify(second);
      for (const hidden of [tenant.id, pkg.id, tenant.contactEmail, 'capacity', 'booked']) {
        expect(text, `${url} ${hidden}`).not.toContain(hidden);
      }
    }
  });

  // Anybody can ask for a business that does not exist, as often as the limits let them.
  it('keeps nothing for long about an address that names no business', async () => {
    const app = await startApp();
    const slug = `t-${randomUUID()}`.slice(0, 40);

    expect(await status(app, base(slug))).toBe(404);

    expect(await redis.ttl(`cache:gen:business:${slug}`)).toBeLessThanOrEqual(300);
  });

  it('is read from the database when it is turned off', async () => {
    const app = await startApp({ CATALOG_CACHE_TTL_SECONDS: '0' });
    const { tenant } = await shop(app);
    await read(app, base(tenant.slug));

    await prisma.tenant.update({ where: { id: tenant.id }, data: { name: 'Changed behind' } });

    expect((await nameOf(app, tenant.slug)).name).toBe('Changed behind');
  });
});

describe('another business', () => {
  it('keeps its own pages when this one changes', async () => {
    const app = await startApp();
    const [a, b] = [await shop(app), await shop(app)];
    await read(app, `${base(b.tenant.slug)}/packages`);
    await prisma.package.update({ where: { id: b.pkg.id }, data: { priceCents: 1 } });

    await a.owner.browser.send('PATCH', `/api/tenant/packages/${a.pkg.id}`, { priceCents: 2 });

    expect(await listed(app, b.tenant.slug)).toMatchObject([{ priceCents: 5000 }]);
  });

  it('that is new is found at once, though it was asked for before it existed', async () => {
    const app = await startApp();
    const admin = await signedIn(app, prisma, 'SUPER_ADMIN', null);
    const slug = `t-${randomUUID()}`.slice(0, 40);
    expect(await status(app, base(slug))).toBe(404);

    const created = await admin.browser.send('POST', '/api/admin/tenants', {
      slug,
      name: 'New business',
      contactEmail: 'new@example.com',
      owner: { email: `o-${randomUUID()}@example.com`, name: 'O', password: randomUUID() },
    });
    expect(created.statusCode, created.body).toBe(201);

    expect(await status(app, base(slug))).toBe(200);
  });
});
