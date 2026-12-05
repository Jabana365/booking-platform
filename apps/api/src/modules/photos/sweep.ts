import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { Storage } from '../../plugins/storage.js';
import { UPLOAD_LIFETIME_MS } from './repository.js';

const everyMs = 10 * 60_000;

// Runs for every business, like the mail worker, so it reads the table directly. An upload whose file
// cannot be removed stays for the next round. Refused and removed photos wait here too, past the
// life of their upload link, so a file sent late with it is removed as well.
export async function sweepPhotos({
  prisma,
  storage,
  now,
}: {
  prisma: PrismaClient;
  storage: Storage;
  now: Date;
}): Promise<number> {
  const stale = await prisma.tourPhoto.findMany({
    where: { confirmedAt: null, createdAt: { lt: new Date(now.getTime() - UPLOAD_LIFETIME_MS) } },
    take: 100,
  });
  let removed = 0;
  for (const photo of stale) {
    await storage.remove(photo.key);
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.tourPhoto.deleteMany({
        where: { id: photo.id, tenantId: photo.tenantId, confirmedAt: null },
      });
      if (count === 0 || photo.discardedAt !== null) return;
      await tx.auditLog.create({
        data: {
          tenantId: photo.tenantId,
          actorUserId: null,
          action: 'photo.expired',
          entityType: 'TourPhoto',
          entityId: photo.id,
        },
      });
      removed += 1;
    });
  }
  return removed;
}

export function startPhotoSweep({
  app,
  prisma,
  storage,
}: {
  app: FastifyInstance;
  prisma: PrismaClient;
  storage: Storage | null;
}): void {
  if (storage === null) return;
  const timer = setInterval(() => {
    sweepPhotos({ prisma, storage, now: new Date() }).catch((error: unknown) =>
      app.log.warn({ err: error }, 'photo sweep failed'),
    );
  }, everyMs);
  timer.unref();
  app.addHook('onClose', () => clearInterval(timer));
}
