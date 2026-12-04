import Fastify from 'fastify';
import { describe, expect, it, onTestFinished } from 'vitest';
import { registerErrorHandlers } from '../src/plugins/errors.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { testDatabaseUrl } from './test-env.js';

describe('when no database connection comes free', () => {
  it('answers that the service is busy, for a query and for a transaction', async () => {
    const prisma = createPrisma(testDatabaseUrl, 1);
    const app = Fastify();
    registerErrorHandlers(app);
    app.get('/query', () => prisma.tenant.count());
    app.get('/transaction', () => prisma.$transaction((tx) => tx.tenant.count()));
    const held = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const holder = prisma.$transaction(
      async () => {
        held.resolve(undefined);
        await release.promise;
      },
      { timeout: 10_000 },
    );
    onTestFinished(async () => {
      release.resolve(undefined);
      await holder;
      await app.close();
      await prisma.$disconnect();
    });
    await held.promise;

    const responses = await Promise.all([app.inject('/query'), app.inject('/transaction')]);

    for (const response of responses) {
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        error: { code: 'UNAVAILABLE', message: 'The service is busy, please try again' },
      });
    }
  });
});
