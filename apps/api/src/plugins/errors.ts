import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Prisma } from '../generated/prisma/client.js';
import { LimiterUnavailable } from './limiter.js';
import { StorageUnavailable } from './storage.js';
import { PaymentRefused, PaymentsUnavailable } from './stripe.js';

// A feature switched off by its settings, such as photos: said plainly, not logged as a failure.
export class NotSetUp extends Error {}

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

// No connection came free in time, a transaction outlived its limit and was rolled back, or a limit
// that must hold could not be counted: the caller may try again. The pool's own error carries no code.
function isOverload(error: Error): boolean {
  return (
    error instanceof LimiterUnavailable ||
    (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2028') ||
    error.message === 'timeout exceeded when trying to connect'
  );
}

// What Fastify refuses before routing, such as a malformed address, passes no hook and no error
// handler. The message is fixed because Fastify's own repeats the address.
export function frameworkError(error: FastifyError, _request: FastifyRequest, reply: FastifyReply) {
  const status = error.statusCode ?? 400;
  void reply
    .code(status)
    .headers({
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none';frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
    })
    .send({ error: { code: 'BAD_REQUEST', message: 'The address is not valid' } });
}

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } }),
  );

  app.setErrorHandler<FastifyError>((error, request, reply) => {
    if (isOverload(error)) {
      request.log.error({ err: error }, 'service busy');
      return reply
        .code(503)
        .send({ error: { code: 'UNAVAILABLE', message: 'The service is busy, please try again' } });
    }
    if (error instanceof NotSetUp) {
      return reply.code(503).send({ error: { code: 'UNAVAILABLE', message: error.message } });
    }
    if (error instanceof StorageUnavailable) {
      request.log.error({ err: error }, 'photo storage unavailable');
      return reply.code(503).send({
        error: { code: 'UNAVAILABLE', message: 'Photo storage did not answer, please try again' },
      });
    }
    if (error instanceof PaymentsUnavailable) {
      request.log.error({ err: error }, 'Stripe unavailable');
      return reply.code(503).send({
        error: { code: 'UNAVAILABLE', message: 'Stripe did not answer, please try again' },
      });
    }
    // Stripe's own words for what it would not do. Only a business's members and Stripe itself
    // are answered this way: a visitor's request turns a refusal into words of its own first.
    if (error instanceof PaymentRefused) {
      request.log.warn({ err: error }, 'Stripe refused');
      return reply.code(409).send({ error: { code: 'CONFLICT', message: error.message } });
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
