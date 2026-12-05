import {
  availabilityQuerySchema,
  createBookingSchema,
  createInquirySchema,
  noQuerySchema,
  publicPackageParamsSchema,
  requestKeyHeadersSchema,
  tenantSlugParamsSchema,
} from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { Cache } from '../../plugins/cache.js';
import type { Storage } from '../../plugins/storage.js';
import { createBooking } from '../bookings/service.js';
import { createInquiry } from '../inquiries/service.js';
import { createCatalog, resolveStorefront, showStorefront } from './service.js';

type TenantParams = z.infer<typeof tenantSlugParamsSchema>;

// Public: the tenant is the one the slug in the path names, and nothing else about the caller counts.
export function storefrontRoutes(
  app: FastifyInstance,
  {
    prisma,
    cache,
    origin,
    storage,
    paysOnline,
  }: {
    prisma: PrismaClient;
    cache: Cache;
    origin: string;
    storage: Storage | null;
    // The platform takes payments; each business still needs Stripe to let it take charges.
    paysOnline: boolean;
  },
): void {
  const business = { schema: { params: tenantSlugParamsSchema, querystring: noQuerySchema } };

  app.get<{ Params: TenantParams }>('/t/:tenantSlug', business, async (request) => {
    const { storefront } = await showStorefront(prisma, cache, request.params.tenantSlug, paysOnline);
    return { storefront };
  });

  app.get<{ Params: TenantParams }>('/t/:tenantSlug/packages', business, async (request) => {
    const { scope } = await showStorefront(prisma, cache, request.params.tenantSlug, paysOnline);
    return { packages: await createCatalog(prisma, scope, cache, storage).list() };
  });

  app.get<{ Params: z.infer<typeof publicPackageParamsSchema> }>(
    '/t/:tenantSlug/packages/:packageSlug',
    { schema: { params: publicPackageParamsSchema, querystring: noQuerySchema } },
    async (request) => {
      const { scope } = await showStorefront(prisma, cache, request.params.tenantSlug, paysOnline);
      return createCatalog(prisma, scope, cache, storage).detail(request.params.packageSlug);
    },
  );

  app.get<{
    Params: z.infer<typeof publicPackageParamsSchema>;
    Querystring: z.infer<typeof availabilityQuerySchema>;
  }>(
    '/t/:tenantSlug/packages/:packageSlug/availability',
    { schema: { params: publicPackageParamsSchema, querystring: availabilityQuerySchema } },
    async (request) => {
      const { tenantSlug, packageSlug } = request.params;
      const { scope, storefront } = await showStorefront(prisma, cache, tenantSlug, paysOnline);
      const catalog = createCatalog(prisma, scope, cache, storage);
      return catalog.availability(packageSlug, storefront.timezone, request.query.month);
    },
  );

  app.post<{
    Params: TenantParams;
    Headers: z.infer<typeof requestKeyHeadersSchema>;
    Body: z.infer<typeof createBookingSchema>;
  }>(
    '/t/:tenantSlug/bookings',
    {
      config: { limit: 'public-write' },
      schema: {
        params: tenantSlugParamsSchema,
        headers: requestKeyHeadersSchema,
        body: createBookingSchema,
        querystring: noQuerySchema,
      },
    },
    async (request, reply) => {
      const { scope, storefront } = await resolveStorefront(prisma, request.params.tenantSlug, paysOnline);
      const key = request.headers['idempotency-key'];
      const business = { currency: storefront.currency, origin };
      const booking = await createBooking(prisma, scope, business, request.body, key);
      return reply.code(201).send({ booking });
    },
  );

  app.post<{
    Params: TenantParams;
    Headers: z.infer<typeof requestKeyHeadersSchema>;
    Body: z.infer<typeof createInquirySchema>;
  }>(
    '/t/:tenantSlug/inquiries',
    {
      config: { limit: 'public-write' },
      schema: {
        params: tenantSlugParamsSchema,
        headers: requestKeyHeadersSchema,
        body: createInquirySchema,
        querystring: noQuerySchema,
      },
    },
    async (request, reply) => {
      const { scope } = await resolveStorefront(prisma, request.params.tenantSlug, paysOnline);
      await createInquiry(prisma, scope, origin, request.body, request.headers['idempotency-key']);
      return reply.code(201).send({ received: true });
    },
  );
}
