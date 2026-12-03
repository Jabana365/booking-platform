import {
  createSlotSchema,
  idParamsSchema,
  listDeparturesQuerySchema,
  listSlotsQuerySchema,
  noQuerySchema,
  repeatSlotsSchema,
  updateSlotSchema,
} from '@booking/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { memberOnly, tenantContext } from '../../plugins/auth.js';
import { listDepartures } from './departures.js';
import { createSlotService } from './service.js';

type IdParams = z.infer<typeof idParamsSchema>;

export function slotRoutes(app: FastifyInstance, { prisma }: { prisma: PrismaClient }): void {
  const serviceFor = (request: FastifyRequest) => createSlotService(prisma, tenantContext(request));

  app.get<{ Querystring: z.infer<typeof listDeparturesQuerySchema> }>(
    '/tenant/departures',
    { preHandler: memberOnly, schema: { querystring: listDeparturesQuerySchema } },
    async (request) => listDepartures(prisma, tenantContext(request), request.query),
  );

  app.get<{ Params: IdParams; Querystring: z.infer<typeof listSlotsQuerySchema> }>(
    '/tenant/packages/:id/slots',
    {
      preHandler: memberOnly,
      schema: { params: idParamsSchema, querystring: listSlotsQuerySchema },
    },
    async (request) => ({
      slots: await serviceFor(request).list(request.params.id, request.query),
    }),
  );

  app.post<{ Params: IdParams; Body: z.infer<typeof createSlotSchema> }>(
    '/tenant/packages/:id/slots',
    {
      preHandler: memberOnly,
      schema: { params: idParamsSchema, body: createSlotSchema, querystring: noQuerySchema },
    },
    async (request, reply) => {
      const slot = await serviceFor(request).create(request.params.id, request.body);
      return reply.code(201).send({ slot });
    },
  );

  app.post<{ Params: IdParams; Body: z.infer<typeof repeatSlotsSchema> }>(
    '/tenant/packages/:id/slots/repeat',
    {
      preHandler: memberOnly,
      schema: { params: idParamsSchema, body: repeatSlotsSchema, querystring: noQuerySchema },
    },
    async (request, reply) => {
      const series = await serviceFor(request).repeat(request.params.id, request.body);
      return reply.code(201).send({ series });
    },
  );

  app.patch<{ Params: IdParams; Body: z.infer<typeof updateSlotSchema> }>(
    '/tenant/slots/:id',
    {
      preHandler: memberOnly,
      schema: { params: idParamsSchema, body: updateSlotSchema, querystring: noQuerySchema },
    },
    async (request) => ({
      slot: await serviceFor(request).setCapacity(request.params.id, request.body.capacity),
    }),
  );

  app.delete<{ Params: IdParams }>(
    '/tenant/slots/:id',
    { preHandler: memberOnly, schema: { params: idParamsSchema, querystring: noQuerySchema } },
    async (request, reply) => {
      await serviceFor(request).remove(request.params.id);
      return reply.code(204).send();
    },
  );
}
