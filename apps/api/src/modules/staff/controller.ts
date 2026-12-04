import {
  createStaffSchema,
  idParamsSchema,
  noQuerySchema,
  updateProfileSchema,
  updateStaffSchema,
} from '@booking/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { memberOnly, ownerOnly, principalOf, tenantContext } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import { createStaffService } from './service.js';

export function staffRoutes(
  app: FastifyInstance,
  { prisma, cache }: { prisma: PrismaClient; cache: Cache },
): void {
  const serviceFor = (request: FastifyRequest) =>
    createStaffService(prisma, tenantContext(request), principalOf(request).role, cache);

  app.get('/tenant', { onRequest: memberOnly }, async (request) => ({
    tenant: await serviceFor(request).tenant(),
  }));

  app.patch<{ Body: z.infer<typeof updateProfileSchema> }>(
    '/tenant',
    { onRequest: ownerOnly, schema: { body: updateProfileSchema, querystring: noQuerySchema } },
    async (request) => ({ tenant: await serviceFor(request).updateProfile(request.body) }),
  );

  app.get('/tenant/staff', { onRequest: ownerOnly }, async (request) => ({
    staff: await serviceFor(request).list(),
  }));

  app.post<{ Body: z.infer<typeof createStaffSchema> }>(
    '/tenant/staff',
    { config: { limit: 'session' }, onRequest: ownerOnly, schema: { body: createStaffSchema } },
    async (request, reply) => {
      const staff = await serviceFor(request).create(request.body);
      return reply.code(201).send({ staff });
    },
  );

  app.patch<{ Params: z.infer<typeof idParamsSchema>; Body: z.infer<typeof updateStaffSchema> }>(
    '/tenant/staff/:id',
    { onRequest: ownerOnly, schema: { params: idParamsSchema, body: updateStaffSchema } },
    async (request) => ({
      staff: await serviceFor(request).setDisabled(request.params.id, request.body.disabled),
    }),
  );
}
