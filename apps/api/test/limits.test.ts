import { randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrisma } from '../src/plugins/prisma.js';
import { createPackage, createSlot, createTenant } from './factories.js';
import { business, client, createLogin, startApp, testPassword } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

// Counters live in the shared test Redis, so each test calls from addresses of its own.
const address = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

const from = (app: FastifyInstance, ip = address()) => client(app, undefined, ip);

function expectLimited(response: LightMyRequestResponse) {
  expect(response.statusCode, response.body).toBe(429);
  expect(response.json()).toEqual({
    error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later' },
  });
  expect(Number(response.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  expect(Number(response.headers['retry-after'])).toBeLessThanOrEqual(60);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.headers['x-content-type-options']).toBe('nosniff');
}

// Signed in against an app with no limits to speak of; the cookies work on any other.
async function members(app: FastifyInstance) {
  const made = await business(await startApp(), prisma);
  const on = (browser: ReturnType<typeof client>, ip = address()) => {
    const copy = from(app, ip);
    for (const [name, value] of browser.cookies) copy.cookies.set(name, value);
    return copy;
  };
  return { ...made, on };
}

async function shop(of?: { id: string; slug: string }) {
  const tenant = of ?? (await createTenant(prisma));
  const pkg = await createPackage(prisma, tenant.id, 'safari', true);
  const slot = await createSlot(prisma, tenant.id, pkg.id);
  const base = `/api/t/${tenant.slug}`;
  const booking = {
    slotId: slot.id,
    partySize: 1,
    customerName: 'Ana',
    customerEmail: 'ana@example.com',
  };
  const question = { name: 'Ana', email: 'ana@example.com', message: 'Is there shade?' };
  return { tenant, base, booking, question };
}

describe('the limit on one address', () => {
  it('stops its requests, and nobody else', async () => {
    const app = await startApp({ RATE_LIMIT_IP_PER_MIN: '3' });
    const busy = from(app);

    for (let n = 0; n < 3; n += 1) expect((await busy.get('/api/auth/me')).statusCode).toBe(401);
    expectLimited(await busy.get('/api/auth/me'));
    expectLimited(await busy.get('/api/nothing'));

    expect((await from(app).get('/api/auth/me')).statusCode).toBe(401);
  });

  it('never applies to the health checks', async () => {
    const app = await startApp({ RATE_LIMIT_IP_PER_MIN: '1' });
    const probe = from(app);

    for (let n = 0; n < 3; n += 1) {
      expect((await probe.get('/api/health')).statusCode).toBe(200);
      expect((await probe.get('/api/ready')).statusCode).toBe(200);
    }
  });

  it('counts writes refused for their token', async () => {
    const app = await startApp({ RATE_LIMIT_IP_PER_MIN: '3' });
    const remoteAddress = address();
    const forge = () =>
      app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { origin: 'http://localhost' },
        remoteAddress,
      });

    for (let n = 0; n < 3; n += 1) expect((await forge()).statusCode).toBe(403);
    expectLimited(await forge());
  });

  it('ignores an address the caller claims for itself', async () => {
    const app = await startApp({ RATE_LIMIT_IP_PER_MIN: '2' });
    const remoteAddress = address();
    const claim = () =>
      app.inject({ url: '/api/auth/me', headers: { 'x-forwarded-for': address() }, remoteAddress });

    await claim();
    await claim();

    expectLimited(await claim());
  });
});

describe('an IPv6 caller', () => {
  const hextet = () => randomInt(1, 0xffff).toString(16);
  const refusedAfterTwo = async (first: string, second: string, third: string) => {
    const app = await startApp({ RATE_LIMIT_IP_PER_MIN: '2' });
    const ask = (ip: string) => from(app, ip).get('/api/auth/me');
    expect((await ask(first)).statusCode).toBe(401);
    expect((await ask(second)).statusCode).toBe(401);
    return (await ask(third)).statusCode === 429;
  };

  // One subscriber holds at least this much, so its addresses share a count.
  it('is counted by its network of 64 bits, however the address is written', async () => {
    const net = `2001:db8:${hextet()}:${hextet()}`;
    const [a, b, c, d] = net.split(':').map((part) => part.padStart(4, '0'));

    const refused = await refusedAfterTwo(
      `${net}::a`,
      `${net}:ffff:ffff:ffff:ffff`,
      `${a}:${b}:${c}:${d}:0000:0000:0000:000D`.toUpperCase(),
    );

    expect(refused).toBe(true);
  });

  it('shares nothing with the network next door', async () => {
    const site = `2001:db8:${hextet()}`;

    expect(await refusedAfterTwo(`${site}:1::a`, `${site}:1::b`, `${site}:2::a`)).toBe(false);
  });

  it('that is an IPv4 address written the IPv6 way is counted by itself', async () => {
    const [one, two, three] = [address(), address(), address()].map((ip) => `::ffff:${ip}`);

    expect(await refusedAfterTwo(one ?? '', two ?? '', three ?? '')).toBe(false);
  });
});

describe('the limit on signing in', () => {
  it('stops guessing from an address, the right password included', async () => {
    const app = await startApp({ RATE_LIMIT_AUTH_PER_MIN: '2' });
    const user = await createLogin(prisma, {
      tenantId: (await createTenant(prisma)).id,
      role: 'TENANT_OWNER',
    });
    const guesser = from(app);
    const login = (password: string) =>
      guesser.send('POST', '/api/auth/login', { email: user.email, password });

    for (let n = 0; n < 2; n += 1) expect((await login('wrong')).statusCode).toBe(401);
    expectLimited(await login('wrong'));
    expectLimited(await login(testPassword));

    // Refreshing has a count of its own.
    expect((await guesser.send('POST', '/api/auth/refresh')).statusCode).toBe(401);
  });

  it('limits refreshing and adding staff by address too', async () => {
    const app = await startApp({ RATE_LIMIT_AUTH_PER_MIN: '1' });
    const { owner, on } = await members(app);
    const browser = on(owner.browser);
    const add = () => browser.send('POST', '/api/tenant/staff', {});

    expect((await add()).statusCode).toBe(400);
    expectLimited(await add());
    expect((await from(app).send('POST', '/api/auth/refresh')).statusCode).toBe(401);
    const again = from(app);
    await again.send('POST', '/api/auth/refresh');
    expectLimited(await again.send('POST', '/api/auth/refresh'));
  });

  it('counts password changes against the account, wherever they come from', async () => {
    const app = await startApp({ RATE_LIMIT_AUTH_PER_MIN: '2' });
    const { owner, staff, on } = await members(app);
    const change = (browser: ReturnType<typeof client>) =>
      on(browser).send('POST', '/api/auth/password', {
        currentPassword: 'wrong',
        newPassword: randomUUID(),
      });

    expect((await change(owner.browser)).statusCode).toBe(400);
    expect((await change(owner.browser)).statusCode).toBe(400);
    expectLimited(await change(owner.browser));

    expect((await change(staff.browser)).statusCode).toBe(400);
  });
});

describe('the limit on public forms', () => {
  it('counts bookings and questions from an address together, and writes nothing more', async () => {
    const app = await startApp({ RATE_LIMIT_BOOKING_PER_MIN: '2' });
    const { tenant, base, booking, question } = await shop();
    const visitor = from(app);

    expect((await visitor.send('POST', `${base}/bookings`, booking)).statusCode).toBe(201);
    expect((await visitor.send('POST', `${base}/inquiries`, question)).statusCode).toBe(201);
    expectLimited(await visitor.send('POST', `${base}/bookings`, booking));
    expectLimited(await visitor.send('POST', `${base}/inquiries`, question));

    expect(await prisma.booking.count({ where: { tenantId: tenant.id } })).toBe(1);
    expect(await prisma.inquiry.count({ where: { tenantId: tenant.id } })).toBe(1);
    expect((await visitor.get(base)).statusCode).toBe(200);
  });
});

describe('the limit on one business', () => {
  // Every try comes from an address of its own.
  it('counts its bookings and questions together, whoever sends them, and no page', async () => {
    const app = await startApp({ RATE_LIMIT_TENANT_PER_MIN: '3' });
    const { tenant, owner, on } = await members(app);
    const { base, booking, question } = await shop(tenant);
    const other = await shop();
    const send = (what: string, body: object, to = base) =>
      from(app).send('POST', `${to}/${what}`, body);
    const read = async () => (await from(app).get(base)).statusCode;

    for (let n = 0; n < 8; n += 1) expect(await read()).toBe(200);
    expect((await send('bookings', booking)).statusCode).toBe(201);
    expect((await send('inquiries', question)).statusCode).toBe(201);
    expect((await send('inquiries', question)).statusCode).toBe(201);
    expectLimited(await send('bookings', booking));
    expectLimited(await send('inquiries', question));

    expect(await read()).toBe(200);
    expect((await on(owner.browser).get('/api/tenant')).statusCode).toBe(200);
    expect((await send('inquiries', other.question, other.base)).statusCode).toBe(201);
  });

  // The address is asked first, so that one sender cannot use up what a business is allowed.
  it('is not used up by an address that is already refused', async () => {
    const app = await startApp({
      RATE_LIMIT_BOOKING_PER_MIN: '1',
      RATE_LIMIT_TENANT_PER_MIN: '2',
    });
    const { base, question } = await shop();
    const busy = from(app);
    const ask = (visitor: ReturnType<typeof from>) =>
      visitor.send('POST', `${base}/inquiries`, question);

    expect((await ask(busy)).statusCode).toBe(201);
    for (let n = 0; n < 3; n += 1) expectLimited(await ask(busy));

    expect((await ask(from(app))).statusCode).toBe(201);
  });

  it('counts its members together, without closing its public forms', async () => {
    const app = await startApp({ RATE_LIMIT_TENANT_PER_MIN: '3' });
    const first = await members(app);
    const second = await members(app);
    const read = (browser: ReturnType<typeof client>) => first.on(browser).get('/api/tenant');

    expect((await read(first.owner.browser)).statusCode).toBe(200);
    expect((await read(first.staff.browser)).statusCode).toBe(200);
    expect((await read(first.owner.browser)).statusCode).toBe(200);
    expectLimited(await read(first.staff.browser));

    const { base, question } = await shop(first.tenant);
    expect((await from(app).send('POST', `${base}/inquiries`, question)).statusCode).toBe(201);
    expect((await second.on(second.owner.browser).get('/api/tenant')).statusCode).toBe(200);
  });
});

describe('without Redis', () => {
  const away = { REDIS_URL: 'redis://127.0.0.1:1' };

  it('refuses sign-in and password changes, and carries on with the rest', async () => {
    const app = await startApp(away);
    const { owner, on } = await members(app);
    const { base, booking } = await shop();
    const unavailable = {
      error: { code: 'UNAVAILABLE', message: 'The service is busy, please try again' },
    };
    const quickly = async (send: () => Promise<LightMyRequestResponse>) => {
      const started = Date.now();
      const response = await send();
      expect(Date.now() - started).toBeLessThan(500);
      return response;
    };

    const login = await from(app).send('POST', '/api/auth/login', {
      email: owner.user.email,
      password: testPassword,
    });
    expect(login.statusCode).toBe(503);
    expect(login.json()).toEqual(unavailable);
    const change = { currentPassword: testPassword, newPassword: randomUUID() };
    expect((await on(owner.browser).send('POST', '/api/auth/password', change)).statusCode).toBe(503);

    expect((await quickly(() => from(app).get(base))).statusCode).toBe(200);
    const book = () => from(app).send('POST', `${base}/bookings`, booking);
    expect((await quickly(book)).statusCode).toBe(201);
    expect((await quickly(() => on(owner.browser).get('/api/tenant'))).statusCode).toBe(200);
    expect((await on(owner.browser).send('POST', '/api/auth/refresh')).statusCode).toBe(200);
  });
});
