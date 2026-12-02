import { idParamsSchema } from '@booking/shared';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { cookieName } from '../src/plugins/security.js';
import { client, startApp, testEnv } from './helpers.js';

const ORIGIN = 'http://localhost';
const BODY_LIMIT = 64 * 1024;
const publicOrigin = { APP_ORIGIN: 'https://book.example.com' };

async function probeApp(overrides?: Record<string, string>) {
  const app = await startApp(overrides);
  app.get('/api/probe', () => ({ ok: true }));
  app.post('/api/probe', { schema: { body: z.strictObject({ n: z.number() }) } }, () => ({
    ok: true,
  }));
  return app;
}

async function issueCsrf(app: FastifyInstance) {
  const response = await app.inject('/api/auth/csrf');
  const [cookie] = response.cookies;
  if (!cookie) throw new Error('no CSRF cookie was set');
  return { response, cookie, token: response.json<{ csrfToken: string }>().csrfToken };
}

function write(
  app: FastifyInstance,
  {
    origin = ORIGIN,
    token,
    cookies = {},
    body = '{"n":1}',
    url = '/api/probe',
  }: {
    origin?: string | null;
    token?: string;
    cookies?: Record<string, string>;
    body?: string;
    url?: string;
  },
) {
  return app.inject({
    method: 'POST',
    url,
    cookies,
    headers: {
      'content-type': 'application/json',
      ...(origin !== null && { origin }),
      ...(token !== undefined && { 'x-csrf-token': token }),
    },
    payload: body,
  });
}

async function validWrite(app: FastifyInstance, options: Parameters<typeof write>[1] = {}) {
  const { cookie, token } = await issueCsrf(app);
  return write(app, { token, cookies: { [cookie.name]: cookie.value }, ...options });
}

function expectForbidden(response: LightMyRequestResponse) {
  expect(response.statusCode).toBe(403);
  expect(response.json()).toEqual({ error: { code: 'FORBIDDEN', message: expect.any(String) } });
}

describe('CSRF and origin checks', () => {
  it('accepts a write with an allowed origin and a valid token', async () => {
    const response = await client(await probeApp()).send('POST', '/api/probe', { n: 1 });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  });

  it('refuses a write without a token', async () => {
    const app = await probeApp();
    const { cookie } = await issueCsrf(app);
    expectForbidden(await write(app, { cookies: { [cookie.name]: cookie.value } }));
  });

  it('refuses a token without its cookie', async () => {
    const app = await probeApp();
    const { token } = await issueCsrf(app);
    expectForbidden(await write(app, { token }));
  });

  it('refuses a token that belongs to another cookie', async () => {
    const app = await probeApp();
    const { cookie } = await issueCsrf(app);
    const { token } = await issueCsrf(app);
    expectForbidden(await write(app, { token, cookies: { [cookie.name]: cookie.value } }));
  });

  it('refuses a cookie whose signature was removed', async () => {
    const app = await probeApp();
    const { cookie, token } = await issueCsrf(app);
    const unsigned = cookie.value.slice(0, cookie.value.lastIndexOf('.'));
    expect(unsigned).not.toBe('');
    expectForbidden(await write(app, { token, cookies: { [cookie.name]: unsigned } }));
  });

  it('takes the token from the header only', async () => {
    const app = await probeApp();
    const { cookie, token } = await issueCsrf(app);
    expectForbidden(
      await write(app, {
        cookies: { [cookie.name]: cookie.value },
        body: JSON.stringify({ n: 1, _csrf: token }),
      }),
    );
  });

  it.each([null, 'null', 'https://evil.example', 'http://localhost.evil.example'])(
    'refuses a write from origin %j, even with a valid token',
    async (origin) => {
      expectForbidden(await validWrite(await probeApp(), { origin }));
    },
  );

  it.each(['PUT', 'PATCH', 'DELETE'] as const)('protects %s too', async (method) => {
    const app = await probeApp();
    app.route({ method, url: '/api/probe', handler: () => ({ ok: true }) });
    expectForbidden(await app.inject({ method, url: '/api/probe', headers: { origin: ORIGIN } }));
  });

  it.each(['GET', 'HEAD'] as const)('asks neither of a %s request', async (method) => {
    const response = await (await probeApp()).inject({ method, url: '/api/probe' });
    expect(response.statusCode).toBe(200);
  });

  it('refuses a forged write before reading its body', async () => {
    const app = await probeApp();
    expectForbidden(await write(app, { body: 'x'.repeat(BODY_LIMIT + 1) }));
  });

  it('covers paths that match no route', async () => {
    const app = await probeApp();
    expectForbidden(await write(app, { url: '/api/nope' }));
    expect((await validWrite(app, { url: '/api/nope' })).statusCode).toBe(404);
  });

  it('lets a route opt out explicitly', async () => {
    const app = await probeApp();
    app.post('/api/hook', { config: { csrf: false } }, () => ({ ok: true }));
    expect((await write(app, { origin: null, url: '/api/hook' })).statusCode).toBe(200);
  });
});

describe('CSRF cookie', () => {
  it.each([
    [{}, 'csrf'],
    [publicOrigin, '__Host-csrf'],
  ])('is locked down for %j as %s', async (overrides, name) => {
    const { response, cookie, token } = await issueCsrf(await startApp(overrides));
    expect(response.statusCode).toBe(200);
    expect(token).toEqual(expect.any(String));
    expect(response.cookies).toHaveLength(1);
    expect(cookie).toMatchObject({
      name,
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
    });
    expect(cookie).not.toHaveProperty('domain');
  });

  it('works under its https name', async () => {
    const app = await probeApp(publicOrigin);
    const response = await validWrite(app, { origin: publicOrigin.APP_ORIGIN });
    expect(response.statusCode).toBe(200);
  });

  it('is replaced when the one presented does not verify', async () => {
    const app = await probeApp();
    const stale = await app.inject({ url: '/api/auth/csrf', cookies: { csrf: 'stale.value' } });
    const [cookie] = stale.cookies;
    const { csrfToken } = stale.json<{ csrfToken: string }>();
    const response = await write(app, { token: csrfToken, cookies: { csrf: cookie?.value ?? '' } });
    expect(response.statusCode).toBe(200);
  });

  it.each([
    ['https://book.example.com', ['__Host-access', '__Host-csrf', '__Secure-refresh']],
    ['http://localhost:3000', ['access', 'csrf', 'refresh']],
    ['http://127.0.0.1', ['access', 'csrf', 'refresh']],
  ])('prefixes cookie names according to %s', (APP_ORIGIN, names) => {
    const env = testEnv({ APP_ORIGIN });
    expect((['access', 'csrf', 'refresh'] as const).map((kind) => cookieName(env, kind))).toEqual(
      names,
    );
  });
});

describe('CORS', () => {
  const extra = 'https://admin.example.com';

  function preflight(app: FastifyInstance, origin: string) {
    return app.inject({
      method: 'OPTIONS',
      url: '/api/probe',
      headers: { origin, 'access-control-request-method': 'PATCH' },
    });
  }

  it.each([ORIGIN, extra])('allows credentialed requests from %s', async (origin) => {
    const response = await preflight(await probeApp({ CORS_ORIGINS: extra }), origin);
    expect(response.statusCode).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(origin);
    expect(response.headers['access-control-allow-credentials']).toBe('true');
    expect(response.headers['access-control-allow-methods']).toContain('PATCH');
  });

  it('does not allow another origin', async () => {
    const response = await preflight(await probeApp(), 'https://evil.example');
    expect(response.headers).not.toHaveProperty('access-control-allow-origin');
  });

  it('answers an OPTIONS request that is not a preflight without a body', async () => {
    const response = await (await probeApp()).inject({ method: 'OPTIONS', url: '/api/probe' });
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
  });

  it('lets an extra allowed origin write', async () => {
    const app = await probeApp({ CORS_ORIGINS: extra });
    const response = await validWrite(app, { origin: extra });
    expect(response.statusCode).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBe(extra);
  });
});

describe('request validation', () => {
  it('names the bad field without repeating its value', async () => {
    const response = await validWrite(await probeApp(), { body: '{"n":"hunter2-value"}' });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: { code: 'BAD_REQUEST', message: expect.stringMatching(/^body\.n: /) },
    });
    expect(response.body).not.toContain('hunter2-value');
  });

  it.each(['{"n":1,"extra":2}', '{}', '[]', 'null'])('rejects the body %s', async (body) => {
    const response = await validWrite(await probeApp(), { body });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('BAD_REQUEST');
  });

  it('reports every problem at once', async () => {
    const response = await validWrite(await probeApp(), { body: '{"n":"x","extra":2}' });
    expect(response.json().error.message).toContain('body.n: ');
    expect(response.json().error.message).toContain('extra');
  });

  async function itemsApp() {
    const app = await startApp();
    const schema = {
      params: idParamsSchema,
      querystring: z.strictObject({ page: z.coerce.number().int().default(1) }),
    };
    app.get('/api/items/:id', { schema }, (request) => request.query);
    return app;
  }

  it('hands the parsed value to the handler', async () => {
    const response = await (await itemsApp()).inject(`/api/items/${crypto.randomUUID()}`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ page: 1 });
  });

  it.each([
    ['/api/items/nope', 'params.id: '],
    [`/api/items/${crypto.randomUUID()}?tenantId=x`, 'querystring: '],
  ])('rejects %s', async (url, problem) => {
    const response = await (await itemsApp()).inject(url);
    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toContain(problem);
  });

  it.each([
    [BODY_LIMIT, 200],
    [BODY_LIMIT + 1, 413],
  ])('answers a %i byte body with %i', async (bytes, status) => {
    const response = await validWrite(await probeApp(), { body: '{"n":1}'.padEnd(bytes) });
    expect(response.statusCode).toBe(status);
    if (status === 413) expect(response.json().error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('response headers', () => {
  it.each([
    ['a successful read', (app: FastifyInstance) => app.inject('/api/probe'), 200],
    ['a successful write', (app: FastifyInstance) => validWrite(app), 200],
    ['a refused write', (app: FastifyInstance) => write(app, {}), 403],
    ['an invalid body', (app: FastifyInstance) => validWrite(app, { body: '{}' }), 400],
    ['an unknown route', (app: FastifyInstance) => app.inject('/api/nope'), 404],
  ])('locks down %s', async (_name, send, status) => {
    const response = await send(await probeApp());
    expect(response.statusCode).toBe(status);
    expect(response.headers['content-security-policy']).toBe(
      "default-src 'none';frame-ancestors 'none'",
    );
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('client error codes', () => {
  it.each([
    [405, 'METHOD_NOT_ALLOWED'],
    [408, 'REQUEST_TIMEOUT'],
    [422, 'UNPROCESSABLE'],
  ])('maps %i to %s', async (statusCode, code) => {
    const app = await startApp();
    app.get('/api/fail', () => {
      throw Object.assign(new Error('refused'), { statusCode });
    });
    const response = await app.inject('/api/fail');
    expect(response.statusCode).toBe(statusCode);
    expect(response.json()).toEqual({ error: { code, message: 'refused' } });
  });
});
