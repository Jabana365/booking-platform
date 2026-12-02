import { noQuerySchema, publicPackageParamsSchema, tenantSlugParamsSchema } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { createCatalog, resolveStorefront } from './service.js';

type TenantParams = z.infer<typeof tenantSlugParamsSchema>;

// Public: the tenant is the one the slug in the path names, and nothing else about the caller counts.
export function storefrontRoutes(app: FastifyInstance, { prisma }: { prisma: PrismaClient }): void {
  const business = { schema: { params: tenantSlugParamsSchema, querystring: noQuerySchema } };

  app.get<{ Params: TenantParams }>('/t/:tenantSlug', business, async (request) => {
    const { storefront } = await resolveStorefront(prisma, request.params.tenantSlug);
    return { storefront };
  });

  app.get<{ Params: TenantParams }>('/t/:tenantSlug/packages', business, async (request) => {
    const { scope } = await resolveStorefront(prisma, request.params.tenantSlug);
    return { packages: await createCatalog(prisma, scope).list() };
  });

  app.get<{ Params: z.infer<typeof publicPackageParamsSchema> }>(
    '/t/:tenantSlug/packages/:packageSlug',
    { schema: { params: publicPackageParamsSchema, querystring: noQuerySchema } },
    async (request) => {
      const { scope } = await resolveStorefront(prisma, request.params.tenantSlug);
      return createCatalog(prisma, scope).detail(request.params.packageSlug);
    },
  );
}
