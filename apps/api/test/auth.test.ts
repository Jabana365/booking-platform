import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import type { $Enums } from '../src/generated/prisma/client.js';
import { hashPassword, verifyPassword } from '../src/modules/auth/password.js';
import { hashRefreshToken, newRefreshToken } from '../src/modules/auth/tokens.js';
import { requireAuth, requireRole, tenantContext } from '../src/plugins/auth.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createTenant } from './factories.js';
import { client, createLogin, signIn, startApp, testEnv, testPassword } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const DAY_MS = 24 * 60 * 60 * 1000;
const httpsOrigin = 'https://book.example.com';
const unauthenticated = { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } };

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

async function account(role: $Enums.Role = 'TENANT_OWNER') {
  const tenant = role === 'SUPER_ADMIN' ? null : await createTenant(prisma);
  const user = await createLogin(prisma, { tenantId: tenant?.id ?? null, role });
  return { tenant, user };
}

async function session(app: FastifyInstance, role?: $Enums.Role) {
  const { tenant, user } = await account(role);
  const { browser, response } = await signIn(app, user.email);
  expect(response.statusCode).toBe(200);
  const access = browser.cookies.get('access') ?? '';
  const refresh = browser.cookies.get('refresh') ?? '';
  const { familyId } = await prisma.refreshToken.findUniqueOrThrow({
    where: { tokenHash: sha256(refresh) },
  });
  return { tenant, user, browser, access, refresh, familyId };
}

const me = (app: FastifyInstance, access: string) =>
  app.inject({ url: '/api/auth/me', cookies: { access } });

const decodePart = (token: string, index: 0 | 1): Record<string, unknown> =>
  JSON.parse(Buffer.from(token.split('.')[index] ?? '', 'base64url').toString());

function forgeJwt(
  claims: object,
  { alg = 'HS256', secret = testEnv().JWT_ACCESS_SECRET } = {},
): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${part({ alg, typ: 'JWT' })}.${part(claims)}`;
  if (alg === 'none') return `${body}.`;
  return `${body}.${createHmac(`sha${alg.slice(2)}`, secret).update(body).digest('base64url')}`;
}

function without(claims: object, name: string) {
  return Object.fromEntries(Object.entries(claims).filter(([key]) => key !== name));
}

function auditRows(actorUserId: string) {
  return prisma.auditLog.findMany({ where: { actorUserId }, orderBy: { id: 'asc' } });
}

function familyRows(familyId: string) {
  return prisma.refreshToken.findMany({ where: { familyId } });
}

function setCookie(response: LightMyRequestResponse, name: string) {
  const cookie = response.cookies.find((candidate) => candidate.name === name);
  if (!cookie) throw new Error(`no ${name} cookie was set`);
  return cookie;
}

describe('passwords', () => {
  it('are hashed with Argon2id at the chosen cost', async () => {
    const hash = await hashPassword(testPassword);
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    await expect(verifyPassword(hash, testPassword)).resolves.toBe(true);
    await expect(verifyPassword(hash, `${testPassword}!`)).resolves.toBe(false);
  });

  it('are salted', async () => {
    expect(await hashPassword(testPassword)).not.toBe(await hashPassword(testPassword));
  });
});

describe('refresh tokens', () => {
  it('are 32 random bytes in base64url, with the SHA-256 hex digest to store', () => {
    const { token, hash } = newRefreshToken();
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(hash).toBe(sha256(token));
    expect(hashRefreshToken(token)).toBe(hash);
    expect(newRefreshToken().token).not.toBe(token);
  });
});

describe('login', () => {
  it('accepts the email in any case, with spaces around it', async () => {
    const tenant = await createTenant(prisma);
    const email = `owner-${randomUUID()}@example.com`;
    const user = await createLogin(prisma, { tenantId: tenant.id, role: 'TENANT_OWNER', email });
    const { response } = await signIn(await startApp(), `  ${email.toUpperCase()} `);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      user: {
        id: user.id,
        email,
        name: user.name,
        role: 'TENANT_OWNER',
        tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name },
      },
    });
  });

  it('reports no tenant for a super admin', async () => {
    const { user } = await account('SUPER_ADMIN');
    const { response } = await signIn(await startApp(), user.email);
    expect(response.json().user).toMatchObject({ role: 'SUPER_ADMIN', tenant: null });
  });

  it.each(['a wrong password', 'an unknown email', 'a disabled user', 'a suspended tenant'])(
    'refuses %s without saying which it was',
    async (problem) => {
      const { tenant, user } = await account();
      if (problem === 'a disabled user') {
        await prisma.user.update({ where: { id: user.id }, data: { disabledAt: new Date() } });
      }
      if (problem === 'a suspended tenant') {
        await prisma.tenant.update({ where: { id: tenant?.id }, data: { status: 'SUSPENDED' } });
      }
      const response = await client(await startApp()).send('POST', '/api/auth/login', {
        email: problem === 'an unknown email' ? `nobody-${randomUUID()}@example.com` : user.email,
        password: problem === 'a wrong password' ? `${testPassword}!` : testPassword,
      });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({
        error: { code: 'UNAUTHORIZED', message: 'Invalid email or password' },
      });
      expect(response.cookies).toEqual([]);
      expect(await prisma.refreshToken.count({ where: { userId: user.id } })).toBe(0);
      expect(await auditRows(user.id)).toEqual([]);
    },
  );

  it.each([
    { email: 'a@example.com' },
    { email: 'a@example.com', password: testPassword, tenantId: randomUUID() },
  ])('rejects the body %j', async (body) => {
    const response = await client(await startApp()).send('POST', '/api/auth/login', body);
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('BAD_REQUEST');
  });

  it('needs the CSRF token', async () => {
    const response = await (await startApp()).inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: testEnv().APP_ORIGIN },
      payload: { email: 'a@example.com', password: testPassword },
    });
    expect(response.statusCode).toBe(403);
  });

  it('stores only the digest of the refresh token', async () => {
    const before = Date.now();
    const { tenant, user, refresh } = await session(await startApp());
    const rows = await prisma.refreshToken.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tokenHash: sha256(refresh), rotatedAt: null, revokedAt: null });
    const expiresAt = rows[0]?.expiresAt.getTime() ?? 0;
    expect(expiresAt).toBeGreaterThanOrEqual(before + 14 * DAY_MS);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 14 * DAY_MS);
    const stored = JSON.stringify([
      rows,
      await prisma.user.findUnique({ where: { id: user.id } }),
      await prisma.auditLog.findMany({ where: { tenantId: tenant?.id } }),
    ]);
    expect(stored).not.toContain(refresh);
  });

  it('issues an HS256 access token that names only the user and the session', async () => {
    const { user, access, familyId } = await session(await startApp());
    expect(decodePart(access, 0)).toMatchObject({ alg: 'HS256' });
    const claims = decodePart(access, 1);
    expect(Object.keys(claims).sort()).toEqual(['exp', 'iat', 'sid', 'sub']);
    expect(claims).toMatchObject({ sub: user.id, sid: familyId });
    expect(Number(claims.exp) - Number(claims.iat)).toBe(900);
  });

  it('follows the configured lifetimes', async () => {
    const app = await startApp({ ACCESS_TOKEN_TTL: '90s', REFRESH_TOKEN_TTL_DAYS: '1' });
    const { user } = await account();
    const { browser, response } = await signIn(app, user.email);
    expect(setCookie(response, 'access').maxAge).toBe(90);
    expect(setCookie(response, 'refresh').maxAge).toBe(86_400);
    const claims = decodePart(browser.cookies.get('access') ?? '', 1);
    expect(Number(claims.exp) - Number(claims.iat)).toBe(90);
    const row = await prisma.refreshToken.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + DAY_MS);
  });

  it.each([
    ['http://localhost', 'access', 'refresh'],
    [httpsOrigin, '__Host-access', '__Secure-refresh'],
  ])('locks down the cookies on %s, when setting and clearing', async (origin, access, refresh) => {
    const app = await startApp({ APP_ORIGIN: origin });
    const { user } = await account();
    const { browser, response: login } = await signIn(app, user.email, origin);
    expect(login.cookies.map((cookie) => cookie.name).sort()).toEqual([access, refresh].sort());
    expect((await browser.get('/api/auth/me')).statusCode).toBe(200);
    const logout = await browser.send('POST', '/api/auth/logout');
    expect(logout.statusCode).toBe(204);

    const locked = { httpOnly: true, secure: true, sameSite: 'Strict' };
    for (const [response, lifetimes] of [
      [login, { [access]: 900, [refresh]: 14 * 86_400 }],
      [logout, undefined],
    ] as const) {
      expect(setCookie(response, access)).toMatchObject({ ...locked, path: '/' });
      expect(setCookie(response, refresh)).toMatchObject({ ...locked, path: '/api/auth' });
      for (const name of [access, refresh]) {
        const cookie = setCookie(response, name);
        expect(cookie).not.toHaveProperty('domain');
        if (lifetimes) {
          expect(cookie.maxAge).toBe(lifetimes[name]);
        } else {
          expect(cookie.value).toBe('');
          expect(cookie.expires?.getTime()).toBeLessThan(Date.now());
        }
      }
    }
  });

  it('forgets only the tokens that expired more than a lifetime ago', async () => {
    const { user } = await account();
    const { user: other } = await account();
    const token = (userId: string, expiredDaysAgo: number) =>
      prisma.refreshToken.create({
        data: {
          userId,
          familyId: randomUUID(),
          tokenHash: newRefreshToken().hash,
          expiresAt: new Date(Date.now() - expiredDaysAgo * DAY_MS),
        },
      });
    const stale = await token(user.id, 15);
    const recent = await token(user.id, 13);
    const foreign = await token(other.id, 15);
    await signIn(await startApp(), user.email);
    const left = await prisma.refreshToken.findMany({
      where: { id: { in: [stale.id, recent.id, foreign.id] } },
    });
    expect(left.map((row) => row.id).sort()).toEqual([recent.id, foreign.id].sort());
  });

  it('writes one audit row in the tenant of the user', async () => {
    const { tenant, user, familyId } = await session(await startApp());
    expect(await auditRows(user.id)).toEqual([
      expect.objectContaining({
        tenantId: tenant?.id,
        action: 'auth.login',
        entityType: 'Session',
        entityId: familyId,
        metadata: null,
      }),
    ]);
  });
});

describe('the current session', () => {
  it('is described to the holder of the access cookie', async () => {
    const { tenant, user, browser } = await session(await startApp());
    const response = await browser.get('/api/auth/me');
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
  });

  it('is refused without the cookie', async () => {
    const response = await (await startApp()).inject('/api/auth/me');
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(unauthenticated);
  });

  it('is refused when the token comes as a bearer header', async () => {
    const app = await startApp();
    const { access } = await session(app);
    const response = await app.inject({
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${access}` },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(unauthenticated);
  });

  it('accepts a token signed the way the server signs', async () => {
    const app = await startApp();
    const { access } = await session(app);
    expect((await me(app, forgeJwt(decodePart(access, 1)))).statusCode).toBe(200);
  });

  type Claims = Record<string, unknown>;
  it.each<[string, (claims: Claims) => string]>([
    ['signed with another secret', (claims) => forgeJwt(claims, { secret: 'x'.repeat(32) })],
    ['signed with another algorithm', (claims) => forgeJwt(claims, { alg: 'HS512' })],
    ['that is unsigned', (claims) => forgeJwt(claims, { alg: 'none' })],
    ['that has expired', (claims) => forgeJwt({ ...claims, exp: Number(claims.iat) - 1 })],
    ['that never expires', (claims) => forgeJwt(without(claims, 'exp'))],
    ['without a session', (claims) => forgeJwt(without(claims, 'sid'))],
    ['without a user', (claims) => forgeJwt(without(claims, 'sub'))],
    ['for a session that does not exist', (claims) => forgeJwt({ ...claims, sid: randomUUID() })],
    ['that is not a token at all', () => 'nonsense'],
  ])('is refused for a token %s', async (_name, forge) => {
    const app = await startApp();
    const { access } = await session(app);
    const response = await me(app, forge(decodePart(access, 1)));
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(unauthenticated);
  });

  it('is refused when the session belongs to another user', async () => {
    const app = await startApp();
    const mine = await session(app);
    const theirs = await session(app);
    const claims = { ...decodePart(mine.access, 1), sid: theirs.familyId };
    expect((await me(app, forgeJwt(claims))).statusCode).toBe(401);
  });

  it.each<[string, (current: Awaited<ReturnType<typeof session>>) => Promise<unknown>]>([
    [
      'the user is disabled',
      ({ user }) => prisma.user.update({ where: { id: user.id }, data: { disabledAt: new Date() } }),
    ],
    [
      'the tenant is suspended',
      ({ tenant }) =>
        prisma.tenant.update({ where: { id: tenant?.id }, data: { status: 'SUSPENDED' } }),
    ],
    [
      'one row of the family is revoked',
      ({ user, familyId }) =>
        prisma.refreshToken.create({
          data: {
            userId: user.id,
            familyId,
            tokenHash: newRefreshToken().hash,
            expiresAt: new Date(Date.now() + DAY_MS),
            revokedAt: new Date(),
          },
        }),
    ],
    [
      'the family has no rows left',
      ({ familyId }) => prisma.refreshToken.deleteMany({ where: { familyId } }),
    ],
  ])('ends as soon as %s', async (_name, change) => {
    const app = await startApp();
    const current = await session(app);
    await change(current);
    const response = await me(app, current.access);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(unauthenticated);
  });

  it('survives a rotated row in its family', async () => {
    const app = await startApp();
    const { familyId, access } = await session(app);
    await prisma.refreshToken.updateMany({ where: { familyId }, data: { rotatedAt: new Date() } });
    expect((await me(app, access)).statusCode).toBe(200);
  });
});

describe('logout', () => {
  it('ends this session only, and clears the cookies', async () => {
    const app = await startApp();
    const { user, browser, access, familyId } = await session(app);
    const elsewhere = await signIn(app, user.email);
    const response = await browser.send('POST', '/api/auth/logout');
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    expect(browser.cookies.has('access')).toBe(false);
    expect(browser.cookies.has('refresh')).toBe(false);
    const rows = await familyRows(familyId);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.revokedAt !== null)).toBe(true);
    expect((await me(app, access)).statusCode).toBe(401);
    expect((await elsewhere.browser.get('/api/auth/me')).statusCode).toBe(200);
  });

  it('works from the refresh cookie alone, and revokes every row of the family', async () => {
    const app = await startApp();
    const { user, browser, familyId } = await session(app);
    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        familyId,
        tokenHash: newRefreshToken().hash,
        expiresAt: new Date(Date.now() + DAY_MS),
      },
    });
    browser.cookies.delete('access');
    expect((await browser.send('POST', '/api/auth/logout')).statusCode).toBe(204);
    const rows = await familyRows(familyId);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.revokedAt !== null)).toBe(true);
  });

  it('writes one audit row, also when repeated', async () => {
    const app = await startApp();
    const { tenant, user, browser, refresh, familyId } = await session(app);
    await browser.send('POST', '/api/auth/logout');
    browser.cookies.set('refresh', refresh);
    expect((await browser.send('POST', '/api/auth/logout')).statusCode).toBe(204);
    const rows = await auditRows(user.id);
    expect(rows.map((row) => row.action)).toEqual(['auth.login', 'auth.logout']);
    expect(rows[1]).toMatchObject({
      tenantId: tenant?.id,
      entityType: 'Session',
      entityId: familyId,
      metadata: null,
    });
  });

  it.each([undefined, 'unknown-token'])('answers 204 for the refresh cookie %j', async (token) => {
    const browser = client(await startApp());
    if (token) browser.cookies.set('refresh', token);
    const response = await browser.send('POST', '/api/auth/logout');
    expect(response.statusCode).toBe(204);
    expect(setCookie(response, 'access').value).toBe('');
    expect(setCookie(response, 'refresh').value).toBe('');
  });
});

describe('guards', () => {
  async function guardedApp() {
    const app = await startApp();
    app.get('/api/probe/owner', { preHandler: [requireAuth, requireRole('TENANT_OWNER')] }, () => ({
      ok: true,
    }));
    app.get(
      '/api/probe/member',
      { preHandler: [requireAuth, requireRole('TENANT_OWNER', 'TENANT_STAFF')] },
      () => ({ ok: true }),
    );
    app.get('/api/probe/unguarded', { preHandler: requireRole('TENANT_OWNER') }, () => ({
      ok: true,
    }));
    app.get('/api/probe/principal', { preHandler: requireAuth }, (request) => request.principal);
    app.get('/api/probe/context', { preHandler: requireAuth }, (request) => tenantContext(request));
    return app;
  }

  function expectForbidden(response: LightMyRequestResponse) {
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: { code: 'FORBIDDEN', message: expect.any(String) } });
  }

  it.each<[string, $Enums.Role, number]>([
    ['/api/probe/owner', 'TENANT_OWNER', 200],
    ['/api/probe/owner', 'TENANT_STAFF', 403],
    ['/api/probe/owner', 'SUPER_ADMIN', 403],
    ['/api/probe/member', 'TENANT_STAFF', 200],
    ['/api/probe/member', 'SUPER_ADMIN', 403],
  ])('answers %s for a %s with %i', async (url, role, status) => {
    const { browser } = await session(await guardedApp(), role);
    const response = await browser.get(url);
    if (status === 403) expectForbidden(response);
    else expect(response.statusCode).toBe(status);
  });

  it.each(['owner', 'unguarded', 'principal'])('answers 401 to a stranger at %s', async (route) => {
    const response = await (await guardedApp()).inject(`/api/probe/${route}`);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(unauthenticated);
  });

  it('takes role and tenant from the database, not from when the user logged in', async () => {
    const { user, browser, familyId, tenant } = await session(await guardedApp());
    await prisma.user.update({ where: { id: user.id }, data: { role: 'TENANT_STAFF' } });
    expectForbidden(await browser.get('/api/probe/owner'));
    expect((await browser.get('/api/probe/principal')).json()).toEqual({
      userId: user.id,
      sessionId: familyId,
      role: 'TENANT_STAFF',
      tenantId: tenant?.id,
    });
  });

  it('builds a tenant context from the principal', async () => {
    const { user, tenant, browser } = await session(await guardedApp(), 'TENANT_STAFF');
    expect((await browser.get('/api/probe/context')).json()).toEqual({
      tenantId: tenant?.id,
      userId: user.id,
    });
  });

  it('has no tenant context for a super admin', async () => {
    const { browser } = await session(await guardedApp(), 'SUPER_ADMIN');
    expectForbidden(await browser.get('/api/probe/context'));
  });
});
