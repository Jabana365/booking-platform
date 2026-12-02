import { createTenantSchema, idParamsSchema, updateTenantStatusSchema } from '@booking/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { principalOf, requireAuth, requireRole } from '../../plugins/auth.js';
import { createTenantService } from './service.js';

// A tenant id from the path is intended here: only a SUPER_ADMIN, who has none, may call.
export function tenantRoutes(app: FastifyInstance, { prisma }: { prisma: PrismaClient }): void {
  const preHandler = [requireAuth, requireRole('SUPER_ADMIN')];
  const serviceFor = (request: FastifyRequest) => createTenantService(prisma, principalOf(request));

  app.post<{ Body: z.infer<typeof createTenantSchema> }>(
    '/tenants',
    { preHandler, schema: { body: createTenantSchema } },
    async (request, reply) => {
      const created = await serviceFor(request).create(request.body);
      return reply.code(201).send(created);
    },
  );

  app.get('/tenants', { preHandler }, async (request) => ({
    tenants: await serviceFor(request).list(),
  }));

  app.patch<{
    Params: z.infer<typeof idParamsSchema>;
    Body: z.infer<typeof updateTenantStatusSchema>;
  }>(
    '/tenants/:id',
    { preHandler, schema: { params: idParamsSchema, body: updateTenantStatusSchema } },
    async (request) => ({
      tenant: await serviceFor(request).setStatus(request.params.id, request.body.status),
    }),
  );
}
