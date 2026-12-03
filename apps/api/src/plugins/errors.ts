import type { FastifyError, FastifyInstance } from 'fastify';
import { Prisma } from '../generated/prisma/client.js';

const clientErrorCodes: Record<number, string> = {
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  408: 'REQUEST_TIMEOUT',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'UNPROCESSABLE',
  429: 'RATE_LIMITED',
};

// No connection came free in time, or a transaction outlived its limit and was rolled back: the
// caller may try again. The pool's own error carries no code.
function isOverload(error: Error): boolean {
  return (
    (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2028') ||
    error.message === 'timeout exceeded when trying to connect'
  );
}

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } }),
  );

  app.setErrorHandler<FastifyError>((error, request, reply) => {
    if (isOverload(error)) {
      request.log.error({ err: error }, 'database busy');
      return reply
        .code(503)
        .send({ error: { code: 'UNAVAILABLE', message: 'The service is busy, please try again' } });
    }
    const status = error.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      const code = clientErrorCodes[status] ?? 'BAD_REQUEST';
      return reply.code(status).send({ error: { code, message: error.message } });
    }
    request.log.error({ err: error }, 'request failed');
    return reply
      .code(status >= 500 ? status : 500)
      .send({ error: { code: 'INTERNAL', message: 'Internal server error' } });
  });
}
