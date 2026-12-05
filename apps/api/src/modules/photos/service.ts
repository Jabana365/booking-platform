import { randomUUID } from 'node:crypto';
import {
  MAX_PHOTOS_PER_TOUR,
  type addPhotoSchema,
  type PhotoDto,
  type PhotoUploadDto,
  type Role,
} from '@booking/shared';
import type { z } from 'zod';
import type { Prisma, PrismaClient, TourPhoto } from '../../generated/prisma/client.js';
import { forbidden, type TenantContext } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import { NotSetUp } from '../../plugins/errors.js';
import type { Storage } from '../../plugins/storage.js';
import { writeAudit } from '../audit/repository.js';
import { packageNotFound } from '../packages/service.js';
import { catalogGroup } from '../storefront/service.js';
import { PhotoRepository, UPLOAD_LIFETIME_MS } from './repository.js';

const extensions: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const failure = (statusCode: number, message: string) =>
  Object.assign(new Error(message), { statusCode });

export const photosNotSetUp = () => new NotSetUp('Photos are not set up');
const photoNotFound = () => failure(404, 'Photo not found');

export function toPhotoDto(
  storage: Storage,
  { id, key, description, contentType, bytes }: TourPhoto,
): PhotoDto {
  return { id, url: storage.publicUrl(key), description, contentType, bytes };
}

export function createPhotoService(
  prisma: PrismaClient,
  context: TenantContext,
  role: Role,
  cache: Pick<Cache, 'forget'>,
  storage: Storage | null,
  maxBytes: number,
) {
  const changedCatalog = () => cache.forget(catalogGroup(context.tenantId));

  // Photos, like the rest of a tour, do not rely on the route guard alone.
  function ready(): Storage {
    if (role !== 'TENANT_OWNER') throw forbidden();
    if (storage === null) throw photosNotSetUp();
    return storage;
  }

  const audit = (action: string, entityId: string) => ({
    tenantId: context.tenantId,
    actorUserId: context.userId,
    action,
    entityType: 'TourPhoto',
    entityId,
  });

  async function inTurn<T>(
    packageId: string,
    run: (photos: PhotoRepository, tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return prisma.$transaction(async (tx) => {
      const photos = new PhotoRepository(tx, context);
      if (!(await photos.takeTurn(packageId))) throw packageNotFound();
      return run(photos, tx);
    });
  }

  async function shown(photos: PhotoRepository, packageId: string, id: string) {
    const found = await photos.find(packageId, id);
    if (!found || found.confirmedAt === null) throw photoNotFound();
    return found;
  }

  return {
    async add(
      packageId: string,
      { contentType, bytes, description }: z.infer<typeof addPhotoSchema>,
    ): Promise<PhotoUploadDto> {
      const store = ready();
      if (bytes > maxBytes) throw failure(413, `A photo may be at most ${maxBytes} bytes`);
      const key = `tenants/${context.tenantId}/tours/${packageId}/${randomUUID()}.${extensions[contentType]}`;
      const photo = await inTurn(packageId, async (photos) => {
        if ((await photos.countHeld(packageId, new Date())) >= MAX_PHOTOS_PER_TOUR) {
          throw failure(409, `A tour has at most ${MAX_PHOTOS_PER_TOUR} photos`);
        }
        return photos.create({ packageId, key, contentType, bytes, description });
      });
      return { photo: { id: photo.id }, upload: await store.signUpload(key, contentType, bytes) };
    },

    async confirm(packageId: string, id: string): Promise<PhotoDto> {
      const store = ready();
      const pending = await new PhotoRepository(prisma, context).find(packageId, id);
      if (!pending) throw photoNotFound();
      if (pending.confirmedAt !== null) return toPhotoDto(store, pending);
      if (pending.createdAt.getTime() < Date.now() - UPLOAD_LIFETIME_MS) throw photoNotFound();

      const stored = await store.look(pending.key);
      if (stored?.contentType !== pending.contentType || stored.bytes !== pending.bytes) {
        await store.remove(pending.key);
        await new PhotoRepository(prisma, context).discard(id);
        throw failure(422, 'The upload did not arrive as declared');
      }

      const confirmed = await inTurn(packageId, async (photos, tx) => {
        const still = await photos.find(packageId, id);
        if (!still) throw photoNotFound();
        if (still.confirmedAt !== null) return still;
        const position = (await photos.listShown([packageId])).length;
        const done = await photos.confirm(id, position);
        await writeAudit(tx, audit('photo.added', id));
        return done;
      });
      await changedCatalog();
      return toPhotoDto(store, confirmed);
    },

    async describe(packageId: string, id: string, description: string): Promise<PhotoDto> {
      const store = ready();
      const described = await inTurn(packageId, async (photos, tx) => {
        const before = await shown(photos, packageId, id);
        if (before.description === description) return before;
        const after = await photos.describe(id, description);
        await writeAudit(tx, audit('photo.described', id));
        return after;
      });
      await changedCatalog();
      return toPhotoDto(store, described);
    },

    async order(packageId: string, ids: string[]): Promise<PhotoDto[]> {
      const store = ready();
      const ordered = await inTurn(packageId, async (photos, tx) => {
        const current = await photos.listShown([packageId]);
        const known = new Set(current.map((photo) => photo.id));
        if (ids.length !== current.length || !ids.every((photoId) => known.has(photoId))) {
          throw failure(409, 'Send every photo of the tour, once each');
        }
        const placed = [];
        for (const [position, photoId] of ids.entries()) {
          placed.push(await photos.place(photoId, position));
        }
        for (const photoId of ids) await writeAudit(tx, audit('photo.reordered', photoId));
        return placed;
      });
      await changedCatalog();
      return ordered.map((photo) => toPhotoDto(store, photo));
    },

    async remove(packageId: string, id: string): Promise<void> {
      const store = ready();
      const found = await new PhotoRepository(prisma, context).find(packageId, id);
      if (!found) throw photoNotFound();
      // The file first: a row without its file would show a broken image, a file without its row is
      // only storage.
      await store.remove(found.key);
      await inTurn(packageId, async (photos, tx) => {
        const still = await photos.find(packageId, id);
        if (!still) return;
        await photos.remove(id);
        if (still.confirmedAt !== null) await photos.closeUp(packageId, still.position);
        await writeAudit(tx, audit('photo.removed', id));
      });
      await changedCatalog();
    },
  };
}
