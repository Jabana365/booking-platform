import type { LightMyRequestResponse } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrisma } from '../src/plugins/prisma.js';
import { business, client, signedIn, startApp } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const refusedFor = (response: LightMyRequestResponse, part: string) => {
  expect(response.statusCode, response.body).toBe(400);
  expect(response.json().error.message).toContain(`${part}: `);
};

describe('query strings', () => {
  it('are refused where a route takes none', async () => {
    const app = await startApp();
    const { owner } = await business(app, prisma);
    const admin = await signedIn(app, prisma, 'SUPER_ADMIN', null);

    refusedFor(await app.inject('/api/health?x=1'), 'querystring');
    refusedFor(await app.inject('/api/auth/csrf?x=1'), 'querystring');
    refusedFor(await owner.browser.get('/api/auth/me?x=1'), 'querystring');
    refusedFor(await owner.browser.get('/api/tenant?x=1'), 'querystring');
    refusedFor(await owner.browser.get('/api/tenant/staff?x=1'), 'querystring');
    refusedFor(await admin.browser.get('/api/admin/tenants?x=1'), 'querystring');
    // A body that passes, since the body is judged first.
    const login = { email: 'nobody@example.com', password: 'x' };
    refusedFor(await client(app).send('POST', '/api/auth/login?x=1', login), 'querystring');
  });

  it('do not disturb a preflight', async () => {
    const response = await (await startApp()).inject({
      method: 'OPTIONS',
      url: '/api/tenant/departures?days=7',
      headers: { origin: 'http://localhost', 'access-control-request-method': 'GET' },
    });

    expect(response.statusCode).toBe(204);
  });
});

describe('bodies where none is expected', () => {
  it.each(['/api/auth/refresh', '/api/auth/logout'])('are refused by %s', async (url) => {
    const browser = client(await startApp());

    refusedFor(await browser.send('POST', url, { x: 1 }), 'body');
  });

  it('may be left out or empty', async () => {
    const browser = client(await startApp());

    expect((await browser.send('POST', '/api/auth/refresh')).statusCode).toBe(401);
    expect((await browser.send('POST', '/api/auth/refresh', {})).statusCode).toBe(401);
    expect((await browser.send('POST', '/api/auth/logout')).statusCode).toBe(204);
    expect((await browser.send('POST', '/api/auth/logout', {})).statusCode).toBe(204);
  });
});

describe('the guard comes first', () => {
  it('answers a stranger 401 and a member without the role 403, whatever they send', async () => {
    const app = await startApp();
    const { staff } = await business(app, prisma);
    const stranger = client(app);

    for (const url of ['/api/tenant/packages', '/api/tenant/staff', '/api/admin/tenants']) {
      expect((await stranger.send('POST', url, { nonsense: true })).statusCode, url).toBe(401);
    }
    expect((await stranger.get('/api/tenant/bookings?nonsense=1')).statusCode).toBe(401);
    expect((await staff.browser.send('POST', '/api/tenant/packages', {})).statusCode).toBe(403);
  });
});

describe('addresses refused before routing', () => {
  it.each([
    ['a malformed one', '/api/%', 400],
    ['one with an over-long part', `/api/t/${'a'.repeat(300)}`, 414],
  ])("answer %s in the API's shape and headers", async (_name, url, status) => {
    const response = await (await startApp()).inject(url);

    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual({
      error: { code: 'BAD_REQUEST', message: 'The address is not valid' },
    });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toBe(
      "default-src 'none';frame-ancestors 'none'",
    );
  });
});
