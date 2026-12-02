import {
  idParamsSchema,
  listInquiriesQuerySchema,
  noQuerySchema,
  updateInquiryStatusSchema,
} from '@booking/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { memberOnly, tenantContext } from '../../plugins/auth.js';
import { createInquiryService } from './service.js';

type IdParams = z.infer<typeof idParamsSchema>;

export function inquiryRoutes(app: FastifyInstance, { prisma }: { prisma: PrismaClient }): void {
  const serviceFor = (request: FastifyRequest) =>
    createInquiryService(prisma, tenantContext(request));

  app.get<{ Querystring: z.infer<typeof listInquiriesQuerySchema> }>(
    '/tenant/inquiries',
    { preHandler: memberOnly, schema: { querystring: listInquiriesQuerySchema } },
    async (request) => serviceFor(request).list(request.query),
  );

  app.get<{ Params: IdParams }>(
    '/tenant/inquiries/:id',
    { preHandler: memberOnly, schema: { params: idParamsSchema, querystring: noQuerySchema } },
    async (request) => ({ inquiry: await serviceFor(request).get(request.params.id) }),
  );

  app.patch<{ Params: IdParams; Body: z.infer<typeof updateInquiryStatusSchema> }>(
    '/tenant/inquiries/:id',
    {
      preHandler: memberOnly,
      schema: {
        params: idParamsSchema,
        body: updateInquiryStatusSchema,
        querystring: noQuerySchema,
      },
    },
    async (request) => ({
      inquiry: await serviceFor(request).setStatus(request.params.id, request.body.status),
    }),
  );
}
