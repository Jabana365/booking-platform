import {
  addPhotoSchema,
  describePhotoSchema,
  idParamsSchema,
  noQuerySchema,
  orderPhotosSchema,
  photoParamsSchema,
} from '@booking/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { ownerOnly, principalOf, tenantContext } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import type { Storage } from '../../plugins/storage.js';
import { createPhotoService } from './service.js';

type IdParams = z.infer<typeof idParamsSchema>;
type PhotoParams = z.infer<typeof photoParamsSchema>;

export function photoRoutes(
  app: FastifyInstance,
  {
    prisma,
    cache,
    storage,
    maxBytes,
  }: { prisma: PrismaClient; cache: Cache; storage: Storage | null; maxBytes: number },
): void {
  const serviceFor = (request: FastifyRequest) =>
    createPhotoService(
      prisma,
      tenantContext(request),
      principalOf(request).role,
      cache,
      storage,
      maxBytes,
    );
  const url = '/tenant/packages/:id/photos';

  app.post<{ Params: IdParams; Body: z.infer<typeof addPhotoSchema> }>(
    url,
    {
      onRequest: ownerOnly,
      schema: { params: idParamsSchema, body: addPhotoSchema, querystring: noQuerySchema },
    },
    async (request, reply) =>
      reply.code(201).send(await serviceFor(request).add(request.params.id, request.body)),
  );

  app.post<{ Params: PhotoParams }>(
    `${url}/:photoId/confirm`,
    { onRequest: ownerOnly, schema: { params: photoParamsSchema, querystring: noQuerySchema } },
    async (request) => ({
      photo: await serviceFor(request).confirm(request.params.id, request.params.photoId),
    }),
  );

  app.patch<{ Params: PhotoParams; Body: z.infer<typeof describePhotoSchema> }>(
    `${url}/:photoId`,
    {
      onRequest: ownerOnly,
      schema: { params: photoParamsSchema, body: describePhotoSchema, querystring: noQuerySchema },
    },
    async (request) => ({
      photo: await serviceFor(request).describe(
        request.params.id,
        request.params.photoId,
        request.body.description,
      ),
    }),
  );

  app.put<{ Params: IdParams; Body: z.infer<typeof orderPhotosSchema> }>(
    `${url}/order`,
    {
      onRequest: ownerOnly,
      schema: { params: idParamsSchema, body: orderPhotosSchema, querystring: noQuerySchema },
    },
    async (request) => ({
      photos: await serviceFor(request).order(request.params.id, request.body.ids),
    }),
  );

  app.delete<{ Params: PhotoParams }>(
    `${url}/:photoId`,
    { onRequest: ownerOnly, schema: { params: photoParamsSchema, querystring: noQuerySchema } },
    async (request, reply) => {
      await serviceFor(request).remove(request.params.id, request.params.photoId);
      return reply.code(204).send();
    },
  );
}
