import { createTenantSchema, idParamsSchema, updateTenantStatusSchema } from '@booking/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { principalOf, requireAuth, requireRole } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import { createTenantService } from './service.js';

// A tenant id from the path is intended here: only a SUPER_ADMIN, who has none, may call.
export function tenantRoutes(
  app: FastifyInstance,
  { prisma, cache }: { prisma: PrismaClient; cache: Cache },
): void {
  const onRequest = [requireAuth, requireRole('SUPER_ADMIN')];
  const serviceFor = (request: FastifyRequest) =>
    createTenantService(prisma, principalOf(request), cache);

  app.post<{ Body: z.infer<typeof createTenantSchema> }>(
    '/tenants',
    { onRequest, schema: { body: createTenantSchema } },
    async (request, reply) => {
      const created = await serviceFor(request).create(request.body);
      return reply.code(201).send(created);
    },
  );

  app.get('/tenants', { onRequest }, async (request) => ({
    tenants: await serviceFor(request).list(),
  }));

  app.patch<{
    Params: z.infer<typeof idParamsSchema>;
    Body: z.infer<typeof updateTenantStatusSchema>;
  }>(
    '/tenants/:id',
    { onRequest, schema: { params: idParamsSchema, body: updateTenantStatusSchema } },
    async (request) => ({
      tenant: await serviceFor(request).setStatus(request.params.id, request.body.status),
    }),
  );
}
