import {
  idParamsSchema,
  listBookingsQuerySchema,
  noQuerySchema,
  searchBookingsSchema,
  updateBookingStatusSchema,
} from '@booking/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { memberOnly, tenantContext } from '../../plugins/auth.js';
import type { Payments } from '../../plugins/stripe.js';
import { createBookingService } from './service.js';

type IdParams = z.infer<typeof idParamsSchema>;

export function bookingRoutes(
  app: FastifyInstance,
  { prisma, payments, origin }: { prisma: PrismaClient; payments: Payments | null; origin: string },
): void {
  const serviceFor = (request: FastifyRequest) => {
    const pay = payments === null ? null : { prisma, payments, origin, log: request.log };
    return createBookingService(prisma, tenantContext(request), pay);
  };

  app.get<{ Querystring: z.infer<typeof listBookingsQuerySchema> }>(
    '/tenant/bookings',
    { onRequest: memberOnly, schema: { querystring: listBookingsQuerySchema } },
    async (request) => serviceFor(request).list(request.query),
  );

  app.get(
    '/tenant/booking-counts',
    { onRequest: memberOnly, schema: { querystring: noQuerySchema } },
    async (request) => ({ counts: await serviceFor(request).counts() }),
  );

  // A search is a POST so that names and emails stay out of logged addresses. It changes nothing.
  app.post<{ Body: z.infer<typeof searchBookingsSchema> }>(
    '/tenant/bookings/search',
    { onRequest: memberOnly, schema: { body: searchBookingsSchema, querystring: noQuerySchema } },
    async (request) => serviceFor(request).search(request.body),
  );

  app.get<{ Params: IdParams }>(
    '/tenant/bookings/:id',
    { onRequest: memberOnly, schema: { params: idParamsSchema, querystring: noQuerySchema } },
    async (request) => ({ booking: await serviceFor(request).get(request.params.id) }),
  );

  app.patch<{ Params: IdParams; Body: z.infer<typeof updateBookingStatusSchema> }>(
    '/tenant/bookings/:id',
    {
      onRequest: memberOnly,
      schema: {
        params: idParamsSchema,
        body: updateBookingStatusSchema,
        querystring: noQuerySchema,
      },
    },
    async (request) => ({
      booking: await serviceFor(request).setStatus(request.params.id, request.body.status),
    }),
  );

  // Only a refund that failed can be asked for again; a cancellation asks for the first.
  app.post<{ Params: IdParams }>(
    '/tenant/bookings/:id/refund',
    { onRequest: memberOnly, schema: { params: idParamsSchema, querystring: noQuerySchema } },
    async (request) => ({ booking: await serviceFor(request).retryRefund(request.params.id) }),
  );
}
