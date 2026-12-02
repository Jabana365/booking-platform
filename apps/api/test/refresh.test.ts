import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { $Enums, Prisma } from '../src/generated/prisma/client.js';
import { hashPassword, verifyPassword } from '../src/modules/auth/password.js';
import { newRefreshToken } from '../src/modules/auth/tokens.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createTenant } from './factories.js';
import { client, createLogin, signIn, startApp, testPassword } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const DAY_MS = 24 * 60 * 60 * 1000;
const newPassword = randomUUID();
const unauthenticated = { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } };
const badCredentials = { error: { code: 'UNAUTHORIZED', message: 'Invalid email or password' } };

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

async function session(app: FastifyInstance, role: $Enums.Role = 'TENANT_OWNER') {
  const tenant = role === 'SUPER_ADMIN' ? null : await createTenant(prisma);
  const user = await createLogin(prisma, { tenantId: tenant?.id ?? null, role });
  return { tenant, user, ...(await anotherSession(app, user.email)) };
}

async function anotherSession(app: FastifyInstance, email: string) {
  const { browser, response } = await signIn(app, email);
  expect(response.statusCode).toBe(200);
  const access = browser.cookies.get('access') ?? '';
  const refresh = browser.cookies.get('refresh') ?? '';
  const { familyId } = await tokenRow(refresh);
  return { browser, access, refresh, familyId };
}

// A second browser holding the same cookies, so that neither sees what the other is sent back.
function twin(app: FastifyInstance, browser: ReturnType<typeof client>) {
  const copy = client(app);
  for (const [name, value] of browser.cookies) copy.cookies.set(name, value);
  return copy;
}

function presenting(app: FastifyInstance, refresh: string) {
  const browser = client(app);
  browser.cookies.set('refresh', refresh);
  return browser.send('POST', '/api/auth/refresh');
}

const me = (app: FastifyInstance, access: string) =>
  app.inject({ url: '/api/auth/me', cookies: { access } });

const tokenRow = (refresh: string) =>
  prisma.refreshToken.findUniqueOrThrow({ where: { tokenHash: sha256(refresh) } });

const familyRows = (familyId: string) =>
  prisma.refreshToken.findMany({ where: { familyId }, orderBy: { id: 'asc' } });

const userRows = (userId: string) =>
  prisma.refreshToken.findMany({ where: { userId }, orderBy: { id: 'asc' } });

const userRow = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });

async function auditActions(actorUserId: string) {
  const rows = await prisma.auditLog.findMany({ where: { actorUserId }, orderBy: { id: 'asc' } });
  return rows.map((row) => row.action).filter((action) => action !== 'auth.login');
}

const rotatedAgo = (refresh: string, seconds: number) =>
  prisma.refreshToken.update({
    where: { tokenHash: sha256(refresh) },
    data: { rotatedAt: new Date(Date.now() - seconds * 1000) },
  });

function cookieNames(response: LightMyRequestResponse) {
  return response.cookies.map((cookie) => cookie.name).sort();
}

function cookieValue(response: LightMyRequestResponse, name: string): string {
  const cookie = response.cookies.find((candidate) => candidate.name === name);
  if (!cookie) throw new Error(`no ${name} cookie was set`);
  return cookie.value;
}

function expectRefused(response: LightMyRequestResponse) {
  expect(response.statusCode).toBe(401);
  expect(response.json()).toEqual(unauthenticated);
  expect(cookieNames(response)).toEqual(['access', 'refresh']);
  expect(response.cookies.map((cookie) => cookie.value)).toEqual(['', '']);
}

// Makes a change in a transaction that stays open until the request under test is either waiting for
// one of its locks or has already answered, then commits. `waited` says which of the two it was.
async function whileUncommitted<T>(
  change: (tx: Prisma.TransactionClient) => Promise<unknown>,
  start: () => Promise<T>,
): Promise<{ response: T; waited: boolean }> {
  const { pending, waited } = await prisma.$transaction(
    async (tx) => {
      await change(tx);
      const [holder] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      let settled = false;
      const pending = start().finally(() => {
        settled = true;
      });
      let waited = false;
      await vi.waitFor(
        async () => {
          const [{ blocked }] = await prisma.$queryRaw<[{ blocked: number }]>`
            SELECT count(*)::int AS blocked FROM pg_stat_activity
            WHERE ${holder.pid}::int = ANY (pg_blocking_pids(pid))`;
          waited = blocked > 0;
          expect(waited || settled).toBe(true);
        },
        { timeout: 3000, interval: 10 },
      );
      return { pending, waited };
    },
    { timeout: 10_000 },
  );
  return { response: await pending, waited };
}

describe('refresh', () => {
  it('rotates the token within its family', async () => {
    const app = await startApp();
    const { tenant, user, browser, refresh, familyId } = await session(app);
    // An expired access cookie is gone from the browser, so refresh must not need it.
    browser.cookies.delete('access');
    const before = Date.now();
    const response = await browser.send('POST', '/api/auth/refresh');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: 'TENANT_OWNER',
        tenant: { id: tenant?.id, slug: tenant?.slug, name: tenant?.name },
      },
    });
    const next = cookieValue(response, 'refresh');
    expect(next).not.toBe(refresh);
    expect((await me(app, cookieValue(response, 'access'))).statusCode).toBe(200);

    const rows = await familyRows(familyId);
    expect(rows).toHaveLength(2);
    expect(await tokenRow(refresh)).toMatchObject({ familyId, revokedAt: null });
    expect((await tokenRow(refresh)).rotatedAt?.getTime()).toBeGreaterThanOrEqual(before);
    const successor = await tokenRow(next);
    expect(successor).toMatchObject({ familyId, rotatedAt: null, revokedAt: null });
    expect(successor.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 14 * DAY_MS);

    const audit = await prisma.auditLog.findMany({
      where: { actorUserId: user.id, action: 'auth.refresh' },
    });
    expect(audit).toMatchObject([
      { tenantId: tenant?.id, entityType: 'Session', entityId: familyId, metadata: null },
    ]);
  });

  it('can be repeated with each new token', async () => {
    const app = await startApp();
    const { browser, familyId } = await session(app);
    for (let turn = 0; turn < 3; turn += 1) {
      expect((await browser.send('POST', '/api/auth/refresh')).statusCode).toBe(200);
    }
    const rows = await familyRows(familyId);
    expect(rows.map((row) => row.rotatedAt === null)).toEqual([false, false, false, true]);
  });

  it('works for a super admin, who has no tenant', async () => {
    const { browser } = await session(await startApp(), 'SUPER_ADMIN');
    const response = await browser.send('POST', '/api/auth/refresh');
    expect(response.statusCode).toBe(200);
    expect(response.json().user).toMatchObject({ role: 'SUPER_ADMIN', tenant: null });
  });

  it('needs the CSRF token', async () => {
    const app = await startApp();
    const { refresh, familyId } = await session(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { origin: 'http://localhost' },
      cookies: { refresh },
    });
    expect(response.statusCode).toBe(403);
    expect(await familyRows(familyId)).toHaveLength(1);
  });

  it('keeps both of two parallel requests with one token signed in', async () => {
    const app = await startApp();
    const { user, browser, familyId } = await session(app);
    const responses = await Promise.all(
      [browser, twin(app, browser)].map((tab) => tab.send('POST', '/api/auth/refresh')),
    );
    expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
    expect(responses.map(cookieNames).sort()).toEqual([['access'], ['access', 'refresh']]);
    const rows = await familyRows(familyId);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.revokedAt === null)).toBe(true);
    expect(await auditActions(user.id)).toEqual(['auth.refresh']);
  });

  it('judges a request that lost the race by what the winner committed', async () => {
    const app = await startApp();
    const { user, browser, refresh, familyId } = await session(app);
    const { response, waited } = await whileUncommitted(
      (tx) =>
        tx.refreshToken.update({
          where: { tokenHash: sha256(refresh) },
          data: { rotatedAt: new Date() },
        }),
      () => browser.send('POST', '/api/auth/refresh'),
    );
    expect(response.statusCode).toBe(200);
    expect(cookieNames(response)).toEqual(['access']);
    expect(waited).toBe(true);
    expect(await familyRows(familyId)).toHaveLength(1);
    expect(await auditActions(user.id)).toEqual([]);
  });

  it('refuses a request that was overtaken by a revocation', async () => {
    const app = await startApp();
    const { browser, familyId } = await session(app);
    const { response, waited } = await whileUncommitted(
      (tx) => tx.refreshToken.updateMany({ where: { familyId }, data: { revokedAt: new Date() } }),
      () => browser.send('POST', '/api/auth/refresh'),
    );
    expectRefused(response);
    expect(waited).toBe(true);
    expect(await familyRows(familyId)).toHaveLength(1);
  });

  it('gives a replay within the grace window a new access cookie only', async () => {
    const app = await startApp();
    const { user, browser, refresh, familyId } = await session(app);
    await browser.send('POST', '/api/auth/refresh');
    await rotatedAgo(refresh, 8);
    const response = await presenting(app, refresh);
    expect(response.statusCode).toBe(200);
    expect(response.json().user.id).toBe(user.id);
    expect(cookieNames(response)).toEqual(['access']);
    expect((await me(app, cookieValue(response, 'access'))).statusCode).toBe(200);
    const rows = await familyRows(familyId);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.revokedAt === null)).toBe(true);
    expect(await auditActions(user.id)).toEqual(['auth.refresh']);
  });

  it('ends the whole family on a replay after the grace window', async () => {
    const app = await startApp();
    const { tenant, user, browser, refresh, familyId } = await session(app);
    const elsewhere = await anotherSession(app, user.email);
    const latest = await browser.send('POST', '/api/auth/refresh');
    await rotatedAgo(refresh, 11);

    expectRefused(await presenting(app, refresh));
    const rows = await familyRows(familyId);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.revokedAt !== null)).toBe(true);
    expectRefused(await presenting(app, cookieValue(latest, 'refresh')));
    expect((await me(app, cookieValue(latest, 'access'))).statusCode).toBe(401);
    expectRefused(await presenting(app, refresh));

    expect(await auditActions(user.id)).toEqual(['auth.refresh', 'auth.refresh_reuse']);
    const reuse = await prisma.auditLog.findMany({
      where: { actorUserId: user.id, action: 'auth.refresh_reuse' },
    });
    expect(reuse).toMatchObject([
      { tenantId: tenant?.id, entityType: 'Session', entityId: familyId, metadata: null },
    ]);
    expect((await me(app, elsewhere.access)).statusCode).toBe(200);
  });

  it.each<[string, number, number]>([
    ['0', 0, 401],
    ['60', 45, 200],
  ])('follows a grace window of %s seconds', async (grace, age, status) => {
    const app = await startApp({ REFRESH_REUSE_GRACE_SECONDS: grace });
    const { browser, refresh } = await session(app);
    await browser.send('POST', '/api/auth/refresh');
    await rotatedAgo(refresh, age);
    expect((await presenting(app, refresh)).statusCode).toBe(status);
  });

  it('revokes the rest of a family that has one revoked row', async () => {
    const app = await startApp();
    const { user, browser, refresh, familyId } = await session(app);
    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        familyId,
        tokenHash: newRefreshToken().hash,
        expiresAt: new Date(Date.now() + DAY_MS),
        revokedAt: new Date(),
      },
    });
    expectRefused(await browser.send('POST', '/api/auth/refresh'));
    expect((await tokenRow(refresh)).revokedAt).not.toBeNull();
    expect(await familyRows(familyId)).toHaveLength(2);
    expect(await auditActions(user.id)).toEqual(['auth.refresh_refused']);
  });

  it.each<[string, (current: Awaited<ReturnType<typeof session>>) => Promise<unknown>]>([
    [
      'a disabled user',
      ({ user }) => prisma.user.update({ where: { id: user.id }, data: { disabledAt: new Date() } }),
    ],
    [
      'a suspended tenant',
      ({ tenant }) =>
        prisma.tenant.update({ where: { id: tenant?.id }, data: { status: 'SUSPENDED' } }),
    ],
  ])('refuses %s and revokes the family', async (_name, change) => {
    const app = await startApp();
    const current = await session(app);
    await change(current);
    expectRefused(await current.browser.send('POST', '/api/auth/refresh'));
    const rows = await familyRows(current.familyId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.revokedAt).not.toBeNull();
    expect(await auditActions(current.user.id)).toEqual(['auth.refresh_refused']);
  });

  it.each<[string, number | null]>([
    ['an expired token', null],
    ['an expired token that was rotated a moment ago', 1],
  ])('refuses %s', async (_name, rotated) => {
    const app = await startApp();
    const { user, browser, refresh, familyId } = await session(app);
    if (rotated !== null) await rotatedAgo(refresh, rotated);
    const before = await prisma.refreshToken.update({
      where: { tokenHash: sha256(refresh) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expectRefused(await browser.send('POST', '/api/auth/refresh'));
    expect(await familyRows(familyId)).toEqual([before]);
    expect(await auditActions(user.id)).toEqual([]);
  });

  it('treats an expired token replayed after the grace window as reuse', async () => {
    const app = await startApp();
    const { user, browser, refresh, familyId } = await session(app);
    await rotatedAgo(refresh, 11);
    await prisma.refreshToken.update({
      where: { tokenHash: sha256(refresh) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expectRefused(await browser.send('POST', '/api/auth/refresh'));
    expect((await familyRows(familyId))[0]?.revokedAt).not.toBeNull();
    expect(await auditActions(user.id)).toEqual(['auth.refresh_reuse']);
  });

  it.each([undefined, 'unknown-token'])('refuses the refresh cookie %j', async (token) => {
    const browser = client(await startApp());
    if (token) browser.cookies.set('refresh', token);
    expectRefused(await browser.send('POST', '/api/auth/refresh'));
  });
});

describe('password change', () => {
  const change = (browser: ReturnType<typeof client>, currentPassword = testPassword) =>
    browser.send('POST', '/api/auth/password', { currentPassword, newPassword });

  const logIn = (app: FastifyInstance, email: string, password: string) =>
    client(app).send('POST', '/api/auth/login', { email, password });

  it('refuses a wrong current password and changes nothing', async () => {
    const app = await startApp();
    const { user, browser, familyId } = await session(app);
    // Read after signing in, which writes the row itself.
    const before = await userRow(user.id);
    const response = await change(browser, `${testPassword}!`);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: { code: 'BAD_REQUEST', message: 'Current password is incorrect' },
    });
    expect(response.cookies).toEqual([]);
    expect(await userRow(user.id)).toEqual(before);
    const rows = await familyRows(familyId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.revokedAt).toBeNull();
    expect(await auditActions(user.id)).toEqual([]);
  });

  it('ends every other session and gives the caller a new one', async () => {
    const app = await startApp();
    const { tenant, user, browser, access, refresh, familyId } = await session(app);
    const other = await anotherSession(app, user.email);
    const bystander = await session(app);
    const response = await change(browser);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: 'TENANT_OWNER',
        tenant: { id: tenant?.id, slug: tenant?.slug, name: tenant?.name },
      },
    });
    expect(cookieNames(response)).toEqual(['access', 'refresh']);
    const started = await tokenRow(cookieValue(response, 'refresh'));
    expect([familyId, other.familyId]).not.toContain(started.familyId);
    const rows = await userRows(user.id);
    expect(rows).toHaveLength(3);
    expect(rows.filter((row) => row.revokedAt === null).map((row) => row.id)).toEqual([started.id]);

    expect((await me(app, other.access)).statusCode).toBe(401);
    expectRefused(await other.browser.send('POST', '/api/auth/refresh'));
    expect((await me(app, access)).statusCode).toBe(401);
    expectRefused(await presenting(app, refresh));
    expect((await browser.get('/api/auth/me')).statusCode).toBe(200);
    expect((await browser.send('POST', '/api/auth/refresh')).statusCode).toBe(200);
    expect((await me(app, bystander.access)).statusCode).toBe(200);

    expect((await logIn(app, user.email, testPassword)).statusCode).toBe(401);
    expect((await logIn(app, user.email, newPassword)).statusCode).toBe(200);
    const stored = await userRow(user.id);
    expect(stored.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    await expect(verifyPassword(stored.passwordHash, newPassword)).resolves.toBe(true);

    const audit = await prisma.auditLog.findMany({
      where: { actorUserId: user.id, action: 'auth.password_changed' },
    });
    expect(audit).toMatchObject([
      { tenantId: tenant?.id, entityType: 'User', entityId: user.id, metadata: null },
    ]);
  });

  it('works for a super admin, who has no tenant', async () => {
    const { browser } = await session(await startApp(), 'SUPER_ADMIN');
    expect((await change(browser)).statusCode).toBe(200);
    expect((await browser.get('/api/auth/me')).statusCode).toBe(200);
  });

  it('needs a signed-in caller', async () => {
    const response = await change(client(await startApp()));
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(unauthenticated);
  });

  it.each([
    { currentPassword: testPassword, newPassword: 'short' },
    { currentPassword: testPassword, newPassword: testPassword },
    { currentPassword: testPassword, newPassword, userId: randomUUID() },
    { newPassword },
  ])('rejects the body %j', async (body) => {
    const { user, browser } = await session(await startApp());
    const before = await userRow(user.id);
    const response = await browser.send('POST', '/api/auth/password', body);
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('BAD_REQUEST');
    expect(await userRow(user.id)).toEqual(before);
  });
});

// Passwords are verified before the transaction opens. Each of these commits a withdrawal of the
// credentials after that check and before the request can write anything.
describe('a change in flight', () => {
  type Subject = Awaited<ReturnType<typeof session>>;
  type Withdrawal = (subject: Subject, tx: Prisma.TransactionClient) => Promise<unknown>;

  const withdrawals: [string, Withdrawal][] = [
    [
      'the password is changed',
      async ({ user }, tx) => {
        const passwordHash = await hashPassword(randomUUID());
        await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      },
    ],
    [
      'the user is disabled',
      ({ user }, tx) => tx.user.update({ where: { id: user.id }, data: { disabledAt: new Date() } }),
    ],
    [
      'the tenant is suspended',
      async ({ user, tenant }, tx) => {
        await tx.tenant.update({ where: { id: tenant?.id }, data: { status: 'SUSPENDED' } });
        await tx.user.update({ where: { id: user.id }, data: { updatedAt: new Date() } });
      },
    ],
  ];

  it.each(withdrawals)('refuses a login while %s', async (_name, withdraw) => {
    const app = await startApp();
    const subject = await session(app);
    const { response, waited } = await whileUncommitted(
      (tx) => withdraw(subject, tx),
      () =>
        client(app).send('POST', '/api/auth/login', {
          email: subject.user.email,
          password: testPassword,
        }),
    );
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(badCredentials);
    expect(response.cookies.map((cookie) => cookie.name)).not.toContain('refresh');
    expect(waited).toBe(true);
    expect(await userRows(subject.user.id)).toHaveLength(1);
    const logins = await prisma.auditLog.count({
      where: { actorUserId: subject.user.id, action: 'auth.login' },
    });
    expect(logins).toBe(1);
  });

  it.each(withdrawals)('refuses a password change while %s', async (_name, withdraw) => {
    const app = await startApp();
    const subject = await session(app);
    let withdrawn: unknown;
    const { response, waited } = await whileUncommitted(
      async (tx) => {
        await withdraw(subject, tx);
        withdrawn = await tx.user.findUniqueOrThrow({ where: { id: subject.user.id } });
      },
      () =>
        subject.browser.send('POST', '/api/auth/password', {
          currentPassword: testPassword,
          newPassword,
        }),
    );
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(unauthenticated);
    expect(waited).toBe(true);
    expect(await userRow(subject.user.id)).toEqual(withdrawn);
    const rows = await userRows(subject.user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.revokedAt).toBeNull();
    expect(await auditActions(subject.user.id)).toEqual([]);
  });

  // The user row has to be taken first: revoking before that would miss a session not yet committed.
  it('revokes a session that was being created when the password changed', async () => {
    const app = await startApp();
    const { user, browser } = await session(app);
    const familyId = randomUUID();
    const { response, waited } = await whileUncommitted(
      async (tx) => {
        await tx.user.update({ where: { id: user.id }, data: { updatedAt: new Date() } });
        await tx.refreshToken.create({
          data: {
            userId: user.id,
            familyId,
            tokenHash: newRefreshToken().hash,
            expiresAt: new Date(Date.now() + DAY_MS),
          },
        });
      },
      () =>
        browser.send('POST', '/api/auth/password', { currentPassword: testPassword, newPassword }),
    );
    expect(response.statusCode).toBe(200);
    expect(waited).toBe(true);
    const rows = await familyRows(familyId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.revokedAt).not.toBeNull();
  });
});
