import { noQuerySchema } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';

// Route schemas are Zod schemas, and handlers receive what they parsed. Must run on the root
// instance before any route.
export function registerValidation(app: FastifyInstance): void {
  // A route that says nothing about its query string takes none, so that no route can forget to.
  // A preflight repeats the address of the request it asks about, query string included.
  app.addHook('onRoute', (route) => {
    if (route.method === 'OPTIONS') return;
    route.schema = { querystring: noQuerySchema, ...route.schema };
  });
  app.setValidatorCompiler<z.ZodType>(({ schema, httpPart }) => (data: unknown) => {
    const result = schema.safeParse(data);
    if (result.success) return { value: result.data };
    // Zod's messages say what was expected and leave the rejected value out.
    const problems = result.error.issues.map(
      (issue) => `${[httpPart, ...issue.path].join('.')}: ${issue.message}`,
    );
    return { error: new Error(problems.join('; ')) };
  });
}
