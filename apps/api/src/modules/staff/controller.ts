import { createStaffSchema, idParamsSchema, updateStaffSchema } from '@booking/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { principalOf, requireAuth, requireRole, tenantContext } from '../../plugins/auth.js';
import { createStaffService } from './service.js';

export function staffRoutes(app: FastifyInstance, { prisma }: { prisma: PrismaClient }): void {
  const members = [requireAuth, requireRole('TENANT_OWNER', 'TENANT_STAFF')];
  const owners = [requireAuth, requireRole('TENANT_OWNER')];
  const serviceFor = (request: FastifyRequest) =>
    createStaffService(prisma, tenantContext(request), principalOf(request).role);

  app.get('/tenant', { preHandler: members }, async (request) => ({
    tenant: await serviceFor(request).tenant(),
  }));

  app.get('/tenant/staff', { preHandler: owners }, async (request) => ({
    staff: await serviceFor(request).list(),
  }));

  app.post<{ Body: z.infer<typeof createStaffSchema> }>(
    '/tenant/staff',
    { preHandler: owners, schema: { body: createStaffSchema } },
    async (request, reply) => {
      const staff = await serviceFor(request).create(request.body);
      return reply.code(201).send({ staff });
    },
  );

  app.patch<{ Params: z.infer<typeof idParamsSchema>; Body: z.infer<typeof updateStaffSchema> }>(
    '/tenant/staff/:id',
    { preHandler: owners, schema: { params: idParamsSchema, body: updateStaffSchema } },
    async (request) => ({
      staff: await serviceFor(request).setDisabled(request.params.id, request.body.disabled),
    }),
  );
}
