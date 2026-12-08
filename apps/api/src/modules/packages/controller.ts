import {
  createPackageSchema,
  idParamsSchema,
  noQuerySchema,
  updatePackageSchema,
} from '@booking/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { memberOnly, ownerOnly, principalOf, tenantContext } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import type { Storage } from '../../plugins/storage.js';
import { createPackageService } from './service.js';

type IdParams = z.infer<typeof idParamsSchema>;

export function packageRoutes(
  app: FastifyInstance,
  { prisma, cache, storage }: { prisma: PrismaClient; cache: Cache; storage: Storage | null },
): void {
  const serviceFor = (request: FastifyRequest) =>
    createPackageService(prisma, tenantContext(request), principalOf(request).role, cache, storage);

  app.get(
    '/tenant/packages',
    { onRequest: memberOnly, schema: { querystring: noQuerySchema } },
    async (request) => ({ packages: await serviceFor(request).list() }),
  );

  app.get<{ Params: IdParams }>(
    '/tenant/packages/:id',
    { onRequest: memberOnly, schema: { params: idParamsSchema, querystring: noQuerySchema } },
    async (request) => ({ package: await serviceFor(request).get(request.params.id) }),
  );

  app.post<{ Body: z.infer<typeof createPackageSchema> }>(
    '/tenant/packages',
    { onRequest: ownerOnly, schema: { body: createPackageSchema, querystring: noQuerySchema } },
    async (request, reply) => {
      const created = await serviceFor(request).create(request.body);
      return reply.code(201).send({ package: created });
    },
  );

  app.patch<{ Params: IdParams; Body: z.infer<typeof updatePackageSchema> }>(
    '/tenant/packages/:id',
    {
      onRequest: ownerOnly,
      schema: { params: idParamsSchema, body: updatePackageSchema, querystring: noQuerySchema },
    },
    async (request) => ({
      package: await serviceFor(request).update(request.params.id, request.body),
    }),
  );
}
