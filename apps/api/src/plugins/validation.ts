import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';

// Route schemas are Zod schemas, and handlers receive what they parsed.
export function registerValidation(app: FastifyInstance): void {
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
