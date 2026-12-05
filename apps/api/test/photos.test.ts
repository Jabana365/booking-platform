import { randomUUID } from 'node:crypto';
import type { PhotoDto, PhotoUploadDto } from '@booking/shared';
import { Redis } from 'ioredis';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { sweepPhotos } from '../src/modules/photos/sweep.js';
import { catalogGroup } from '../src/modules/storefront/service.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createStorage } from '../src/plugins/storage.js';
import { createPackage } from './factories.js';
import { business, startApp, testEnv, uploadThrough, whileUncommitted } from './helpers.js';
import { testDatabaseUrl, testStorage } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const env = testEnv(testStorage);
if (!env.storage) throw new Error('storage settings missing');
const storage = createStorage(env.storage);

const jpeg = (size = 64) => Buffer.alloc(size, 0xd8);
const photoInput = (bytes = 64, description = 'Dunes at sunset') => ({
  contentType: 'image/jpeg',
  bytes,
  description,
});

type Browser = Awaited<ReturnType<typeof business>>['owner']['browser'];
const photosUrl = (tourId: string) => `/api/tenant/packages/${tourId}/photos`;

async function tourOf(owner: { browser: Browser }, tenantId: string) {
  const tour = await createPackage(prisma, tenantId);
  return { tour, browser: owner.browser };
}

async function add(browser: Browser, tourId: string, description = 'Dunes at sunset') {
  const response = await browser.send('POST', photosUrl(tourId), photoInput(64, description));
  expect(response.statusCode).toBe(201);
  const created = response.json<PhotoUploadDto>();
  expect((await uploadThrough(created.upload, jpeg())).ok).toBe(true);
  const confirmed = await browser.send('POST', `${photosUrl(tourId)}/${created.photo.id}/confirm`);
  expect(confirmed.statusCode).toBe(200);
  return confirmed.json<{ photo: PhotoDto }>().photo;
}

// The photos a tour still has; refused and removed ones wait hidden for the sweep.
const rows = (packageId: string) =>
  prisma.tourPhoto.findMany({ where: { packageId, discardedAt: null }, orderBy: { position: 'asc' } });

function unconfirmed(tenantId: string, packageId: string, createdAt = new Date()) {
  return prisma.tourPhoto.create({
    data: {
      tenantId,
      packageId,
      key: `tenants/${tenantId}/tours/${packageId}/${randomUUID()}.jpg`,
      contentType: 'image/jpeg',
      bytes: 64,
      description: 'Waiting',
      position: 0,
      createdAt,
    },
  });
}

async function confirmedRows(db: PrismaClient, tenantId: string, packageId: string, count: number) {
  for (let position = 0; position < count; position += 1) {
    await db.tourPhoto.create({
      data: {
        tenantId,
        packageId,
        key: `tenants/${tenantId}/tours/${packageId}/${randomUUID()}.jpg`,
        contentType: 'image/jpeg',
        bytes: 64,
        description: `Photo ${position}`,
        position,
        confirmedAt: new Date(),
      },
    });
  }
}

const auditOf = (action: string, entityId: string) =>
  prisma.auditLog.findMany({ where: { action, entityId } });

describe('tour photos', () => {
  it('an owner adds a photo: signs, uploads, confirms, and the tour lists it', async () => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);

    const photo = await add(browser, tour.id);

    expect(photo).toEqual({
      id: expect.any(String),
      url: expect.stringMatching(new RegExp(`^${testStorage.MEDIA_BASE_URL}/tenants/`)),
      description: 'Dunes at sunset',
      contentType: 'image/jpeg',
      bytes: 64,
    });
    const listed = await browser.get(`/api/tenant/packages/${tour.id}`);
    expect(listed.json<{ package: { photos: PhotoDto[] } }>().package.photos).toEqual([photo]);
    expect((await fetch(photo.url)).ok).toBe(true);
  });

  it('the key is chosen by the API, under the business and tour', async () => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);

    const chosen = await browser.send('POST', photosUrl(tour.id), {
      ...photoInput(),
      key: `tenants/${randomUUID()}/x.jpg`,
    });
    expect(chosen.statusCode).toBe(400);

    await add(browser, tour.id);
    const [row] = await rows(tour.id);
    expect(row?.key).toMatch(
      new RegExp(`^tenants/${tenant.id}/tours/${tour.id}/[0-9a-f-]{36}\\.jpg$`),
    );
  });

  it('staff cannot add, reorder, describe or remove photos', async () => {
    const { tenant, owner, staff } = await business(await startApp(testStorage), prisma);
    const { tour } = await tourOf(owner, tenant.id);
    const photo = await add(owner.browser, tour.id);

    for (const response of [
      await staff.browser.send('POST', photosUrl(tour.id), photoInput()),
      await staff.browser.send('POST', `${photosUrl(tour.id)}/${photo.id}/confirm`),
      await staff.browser.send('PATCH', `${photosUrl(tour.id)}/${photo.id}`, { description: 'x' }),
      await staff.browser.send('PUT', `${photosUrl(tour.id)}/order`, { ids: [photo.id] }),
      await staff.browser.send('DELETE', `${photosUrl(tour.id)}/${photo.id}`),
    ]) {
      expect(response.statusCode).toBe(403);
    }
    expect(await rows(tour.id)).toHaveLength(1);
  });

  it("another business's tour or photo answers 404 and signs nothing", async () => {
    const app = await startApp(testStorage);
    const mine = await business(app, prisma);
    const theirs = await business(app, prisma);
    const { tour: theirTour } = await tourOf(theirs.owner, theirs.tenant.id);
    const theirPhoto = await add(theirs.owner.browser, theirTour.id);
    const { tour: myTour } = await tourOf(mine.owner, mine.tenant.id);
    const browser = mine.owner.browser;

    for (const response of [
      await browser.send('POST', photosUrl(theirTour.id), photoInput()),
      await browser.send('POST', `${photosUrl(theirTour.id)}/${theirPhoto.id}/confirm`),
      await browser.send('POST', `${photosUrl(myTour.id)}/${theirPhoto.id}/confirm`),
      await browser.send('PATCH', `${photosUrl(theirTour.id)}/${theirPhoto.id}`, {
        description: 'Mine now',
      }),
      await browser.send('PUT', `${photosUrl(theirTour.id)}/order`, { ids: [theirPhoto.id] }),
      await browser.send('DELETE', `${photosUrl(theirTour.id)}/${theirPhoto.id}`),
      await browser.send('DELETE', `${photosUrl(myTour.id)}/${theirPhoto.id}`),
    ]) {
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toMatch(/X-Amz-Signature/);
    }
    expect(await rows(theirTour.id)).toMatchObject([{ description: 'Dunes at sunset' }]);
    expect(await rows(myTour.id)).toEqual([]);
    expect((await fetch(theirPhoto.url)).ok).toBe(true);
  });

  it('a ninth photo is refused, counting uploads not yet confirmed', async () => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);
    await confirmedRows(prisma, tenant.id, tour.id, 7);
    await unconfirmed(tenant.id, tour.id);

    const response = await browser.send('POST', photosUrl(tour.id), photoInput());

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      error: { code: 'CONFLICT', message: 'A tour has at most 8 photos' },
    });
  });

  it('an upload not confirmed within an hour no longer counts', async () => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);
    await confirmedRows(prisma, tenant.id, tour.id, 7);
    await unconfirmed(tenant.id, tour.id, new Date(Date.now() - 61 * 60_000));

    const response = await browser.send('POST', photosUrl(tour.id), photoInput());
    expect(response.statusCode).toBe(201);
  });

  it('two uploads at once with seven photos: one succeeds, one is refused', async () => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);
    await confirmedRows(prisma, tenant.id, tour.id, 7);

    const { response, waited } = await whileUncommitted(
      prisma,
      async (tx) => {
        await tx.package.updateMany({
          where: { id: tour.id, tenantId: tenant.id },
          data: { updatedAt: new Date() },
        });
        await tx.tourPhoto.create({
          data: {
            tenantId: tenant.id,
            packageId: tour.id,
            key: `tenants/${tenant.id}/tours/${tour.id}/${randomUUID()}.jpg`,
            contentType: 'image/jpeg',
            bytes: 64,
            description: 'The other upload',
            position: 0,
          },
        });
      },
      () => browser.send('POST', photosUrl(tour.id), photoInput()),
    );

    expect(waited).toBe(true);
    expect(response.statusCode).toBe(409);
    expect(await rows(tour.id)).toHaveLength(8);
  });

  it('a request larger than the limit is refused before anything is signed', async () => {
    const { tenant, owner } = await business(
      await startApp({ ...testStorage, UPLOAD_MAX_BYTES: '100' }),
      prisma,
    );
    const { tour, browser } = await tourOf(owner, tenant.id);

    const response = await browser.send('POST', photosUrl(tour.id), photoInput(101));

    expect(response.statusCode).toBe(413);
    expect(response.json()).toEqual({
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'A photo may be at most 100 bytes' },
    });
    expect(await rows(tour.id)).toEqual([]);
  });

  it.each([
    ['larger', { 'content-type': 'image/jpeg' }, jpeg(128)],
    ['of another type', { 'content-type': 'image/png' }, jpeg()],
  ])('an upload %s than declared is refused at confirm and removed', async (_n, headers, body) => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);
    const created = (await browser.send('POST', photosUrl(tour.id), photoInput())).json<PhotoUploadDto>();
    await uploadThrough({ url: created.upload.url, headers }, body);
    const [row] = await rows(tour.id);
    // Put there by other means, as a store that ignored the signature would.
    if (row && (await storage.look(row.key)) === null) {
      const link = await storage.signUpload(row.key, headers['content-type'], body.length);
      await uploadThrough(link, body);
    }

    const response = await browser.send('POST', `${photosUrl(tour.id)}/${created.photo.id}/confirm`);

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({
      error: { code: 'UNPROCESSABLE', message: 'The upload did not arrive as declared' },
    });
    expect(await rows(tour.id)).toEqual([]);
    expect(row && (await storage.look(row.key))).toBeNull();
  });

  it('confirming before anything was uploaded is refused and removed', async () => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);
    const created = (await browser.send('POST', photosUrl(tour.id), photoInput())).json<PhotoUploadDto>();

    const response = await browser.send('POST', `${photosUrl(tour.id)}/${created.photo.id}/confirm`);

    expect(response.statusCode).toBe(422);
    expect(await rows(tour.id)).toEqual([]);
  });

  it('reorder needs exactly the tour photos; the first is the cover', async () => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);
    const [first, second, third] = [
      await add(browser, tour.id, 'First'),
      await add(browser, tour.id, 'Second'),
      await add(browser, tour.id, 'Third'),
    ];
    if (!first || !second || !third) throw new Error('photos missing');
    const order = `${photosUrl(tour.id)}/order`;

    for (const ids of [[third.id, first.id], [third.id, first.id, second.id, randomUUID()]]) {
      expect((await browser.send('PUT', order, { ids })).statusCode).toBe(409);
    }
    const response = await browser.send('PUT', order, { ids: [third.id, first.id, second.id] });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ photos: PhotoDto[] }>().photos.map(({ description }) => description)).toEqual([
      'Third',
      'First',
      'Second',
    ]);
    expect((await rows(tour.id)).map(({ position }) => position)).toEqual([0, 1, 2]);
  });

  it('describing a photo changes its description only', async () => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);
    const photo = await add(browser, tour.id);

    const response = await browser.send('PATCH', `${photosUrl(tour.id)}/${photo.id}`, {
      description: '  <b>Camels</b> at dawn ',
    });

    expect(response.json<{ photo: PhotoDto }>().photo).toEqual({
      ...photo,
      description: '<b>Camels</b> at dawn',
    });
  });

  it('removing a photo deletes its file and closes up the order', async () => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);
    const photos = [
      await add(browser, tour.id, 'First'),
      await add(browser, tour.id, 'Second'),
      await add(browser, tour.id, 'Third'),
    ];
    const removed = photos[1];
    if (!removed) throw new Error('photo missing');
    const [row] = (await rows(tour.id)).filter(({ id }) => id === removed.id);

    const response = await browser.send('DELETE', `${photosUrl(tour.id)}/${removed.id}`);

    expect(response.statusCode).toBe(204);
    expect((await rows(tour.id)).map(({ description, position }) => [description, position])).toEqual([
      ['First', 0],
      ['Third', 1],
    ]);
    expect(row && (await storage.look(row.key))).toBeNull();
  });

  it('with storage unreachable, confirm and remove answer 503 and change nothing', async () => {
    const { tenant, owner } = await business(
      await startApp({ ...testStorage, PHOTOS_ENDPOINT: 'http://127.0.0.1:9' }),
      prisma,
    );
    const { tour, browser } = await tourOf(owner, tenant.id);
    const waiting = await unconfirmed(tenant.id, tour.id);
    await confirmedRows(prisma, tenant.id, tour.id, 1);
    const before = await rows(tour.id);
    const shown = before.find(({ confirmedAt }) => confirmedAt !== null);
    if (!shown) throw new Error('photo missing');

    for (const response of [
      await browser.send('POST', `${photosUrl(tour.id)}/${waiting.id}/confirm`),
      await browser.send('DELETE', `${photosUrl(tour.id)}/${shown.id}`),
    ]) {
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        error: { code: 'UNAVAILABLE', message: 'Photo storage did not answer, please try again' },
      });
    }
    expect(await rows(tour.id)).toEqual(before);
  });

  it('without storage settings every photo route answers 503 and tours still work', async () => {
    const { tenant, owner } = await business(await startApp(), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);
    const id = randomUUID();

    for (const response of [
      await browser.send('POST', photosUrl(tour.id), photoInput()),
      await browser.send('POST', `${photosUrl(tour.id)}/${id}/confirm`),
      await browser.send('PATCH', `${photosUrl(tour.id)}/${id}`, { description: 'x' }),
      await browser.send('PUT', `${photosUrl(tour.id)}/order`, { ids: [id] }),
      await browser.send('DELETE', `${photosUrl(tour.id)}/${id}`),
    ]) {
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        error: { code: 'UNAVAILABLE', message: 'Photos are not set up' },
      });
    }
    const listed = await browser.get(`/api/tenant/packages/${tour.id}`);
    expect(listed.statusCode).toBe(200);
    expect(listed.json<{ package: { photos: PhotoDto[] } }>().package.photos).toEqual([]);
  });

  it('every change writes its audit row and clears the catalog', async () => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);
    const redis = new Redis(env.REDIS_URL);
    onTestFinished(() => redis.disconnect());
    const generation = () => redis.get(`cache:gen:${catalogGroup(tenant.id)}`);
    const cleared: boolean[] = [];
    async function step<T>(run: () => Promise<T>): Promise<T> {
      const before = await generation();
      const result = await run();
      cleared.push((await generation()) !== before);
      return result;
    }

    const photo = await step(() => add(browser, tour.id));
    await step(() => browser.send('PATCH', `${photosUrl(tour.id)}/${photo.id}`, { description: 'Again' }));
    await step(() => browser.send('PUT', `${photosUrl(tour.id)}/order`, { ids: [photo.id] }));
    await step(() => browser.send('DELETE', `${photosUrl(tour.id)}/${photo.id}`));

    expect(cleared).toEqual([true, true, true, true]);
    for (const action of ['photo.added', 'photo.described', 'photo.reordered', 'photo.removed']) {
      expect(await auditOf(action, photo.id)).toMatchObject([
        { tenantId: tenant.id, actorUserId: owner.user.id, entityType: 'TourPhoto' },
      ]);
    }
  });

  // The signed link outlives the refusal or the removal; a file sent with it later must not stay.
  it('a file sent after its upload was refused is removed by the sweep', async () => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);
    const created = (await browser.send('POST', photosUrl(tour.id), photoInput())).json<PhotoUploadDto>();
    const { key } = await prisma.tourPhoto.findUniqueOrThrow({ where: { id: created.photo.id } });
    const refused = await browser.send('POST', `${photosUrl(tour.id)}/${created.photo.id}/confirm`);
    expect(refused.statusCode).toBe(422);
    expect((await uploadThrough(created.upload, jpeg())).ok).toBe(true);

    await sweepPhotos({ prisma, storage, now: new Date(Date.now() + 61 * 60_000) });

    expect(await storage.look(key)).toBeNull();
    expect(await auditOf('photo.expired', created.photo.id)).toEqual([]);
  });

  it('a file sent again after its photo was removed is removed by the sweep', async () => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);
    const created = (await browser.send('POST', photosUrl(tour.id), photoInput())).json<PhotoUploadDto>();
    await uploadThrough(created.upload, jpeg());
    await browser.send('POST', `${photosUrl(tour.id)}/${created.photo.id}/confirm`);
    const { key } = await prisma.tourPhoto.findUniqueOrThrow({ where: { id: created.photo.id } });
    expect((await browser.send('DELETE', `${photosUrl(tour.id)}/${created.photo.id}`)).statusCode).toBe(204);
    expect((await uploadThrough(created.upload, jpeg())).ok).toBe(true);

    await sweepPhotos({ prisma, storage, now: new Date(Date.now() + 61 * 60_000) });

    expect(await storage.look(key)).toBeNull();
  });

  it('the sweep removes an unconfirmed upload after an hour, and its file', async () => {
    const { tenant, owner } = await business(await startApp(testStorage), prisma);
    const { tour, browser } = await tourOf(owner, tenant.id);
    const created = (await browser.send('POST', photosUrl(tour.id), photoInput())).json<PhotoUploadDto>();
    await uploadThrough(created.upload, jpeg());
    const fresh = await unconfirmed(tenant.id, tour.id);
    await prisma.tourPhoto.update({
      where: { id: created.photo.id },
      data: { createdAt: new Date(Date.now() - 61 * 60_000) },
    });
    const old = await prisma.tourPhoto.findUniqueOrThrow({ where: { id: created.photo.id } });

    await sweepPhotos({ prisma, storage, now: new Date() });

    expect((await rows(tour.id)).map(({ id }) => id)).toEqual([fresh.id]);
    expect(await storage.look(old.key)).toBeNull();
    expect(await auditOf('photo.expired', old.id)).toMatchObject([
      { tenantId: tenant.id, actorUserId: null, entityType: 'TourPhoto' },
    ]);
  });
});
