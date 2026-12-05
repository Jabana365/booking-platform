import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { ownerOnly, tenantContext } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import { NotSetUp } from '../../plugins/errors.js';
import { BadSignature, type Payments } from '../../plugins/stripe.js';
import { createConnectService } from './connect.js';
import { handleEvent } from './events.js';

const notSetUp = () => new NotSetUp('Payments are not set up');

interface Options {
  prisma: PrismaClient;
  cache: Cache;
  payments: Payments | null;
  origin: string;
}

export function paymentRoutes(app: FastifyInstance, { prisma, cache, payments, origin }: Options): void {
  const serviceFor = (request: FastifyRequest) => {
    if (payments === null) throw notSetUp();
    return createConnectService(prisma, cache, payments, tenantContext(request), origin);
  };

  app.get('/tenant/stripe', { onRequest: ownerOnly }, async (request) => ({
    stripe: await serviceFor(request).show(),
  }));

  app.post('/tenant/stripe/connect', { onRequest: ownerOnly }, async (request) =>
    serviceFor(request).connect(),
  );

  app.post('/tenant/stripe/refresh', { onRequest: ownerOnly }, async (request) => ({
    stripe: await serviceFor(request).refresh(),
  }));

  void app.register(webhookRoute, { prisma, cache, payments, origin });
}

// Its own plugin, so that only this route reads JSON as the bytes Stripe signed.
async function webhookRoute(
  app: FastifyInstance,
  { prisma, cache, payments, origin }: Options,
): Promise<void> {
  // Stripe's events here are a few kilobytes.
  const bodyLimit = 256 * 1024;
  app.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit }, (_request, body, done) =>
    done(null, body),
  );

  // Stripe holds no CSRF token; the signature is what proves the sender.
  app.post('/stripe/webhook', { bodyLimit, config: { csrf: false } }, async (request) => {
    if (payments === null) throw notSetUp();
    let event;
    try {
      event = payments.verifyEvent(request.body as Buffer, headerOf(request, 'stripe-signature'));
    } catch (error) {
      if (!(error instanceof BadSignature)) throw error;
      throw Object.assign(new Error('Bad signature'), { statusCode: 400 });
    }
    await handleEvent({ prisma, cache, payments, origin, log: request.log }, event);
    return { received: true };
  });
}

function headerOf(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === 'string' ? value : undefined;
}
