import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { verifyPassword } from '../src/modules/auth/password.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createTenant } from './factories.js';
import { client, signedIn, startApp, testPassword, whileUncommitted } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const change = { currentPassword: testPassword, newPassword: randomUUID() };

async function owner(app: FastifyInstance) {
  const tenant = await createTenant(prisma);
  const signed = await signedIn(app, prisma, 'TENANT_OWNER', tenant.id);
  const { familyId } = await prisma.refreshToken.findFirstOrThrow({
    where: { userId: signed.user.id },
  });
  return { ...signed, familyId };
}

const liveFamilies = async (userId: string) => {
  const rows = await prisma.refreshToken.findMany({ where: { userId } });
  const dead = new Set(rows.filter((row) => row.revokedAt).map((row) => row.familyId));
  return new Set(rows.map((row) => row.familyId).filter((family) => !dead.has(family))).size;
};

const audits = async (userId: string) =>
  (await prisma.auditLog.findMany({ where: { actorUserId: userId }, orderBy: { id: 'asc' } })).map(
    (row) => row.action,
  );

describe('a password change and the end of its session', () => {
  // Logging out and detecting a reused token both revoke the whole family.
  it.each([
    ['fresh', false],
    ['refreshed', true],
  ])('does not outlive a revocation of a %s session that was in progress', async (_n, rotate) => {
    const app = await startApp();
    const { browser, user, familyId } = await owner(app);
    if (rotate) expect((await browser.send('POST', '/api/auth/refresh')).statusCode).toBe(200);

    const { response, waited } = await whileUncommitted(
      prisma,
      (tx) => tx.refreshToken.updateMany({ where: { familyId }, data: { revokedAt: new Date() } }),
      () => browser.send('POST', '/api/auth/password', change),
    );

    expect(waited).toBe(true);
    expect(response.statusCode, response.body).toBe(401);
    const { passwordHash } = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(await verifyPassword(passwordHash, testPassword)).toBe(true);
    expect(await liveFamilies(user.id)).toBe(0);
    expect(await audits(user.id)).not.toContain('auth.password_changed');
  });

  it('still keeps the caller signed in when nothing competes', async () => {
    const app = await startApp();
    const { browser, user } = await owner(app);

    expect((await browser.send('POST', '/api/auth/password', change)).statusCode).toBe(200);
    expect((await browser.get('/api/auth/me')).statusCode).toBe(200);
    expect(await liveFamilies(user.id)).toBe(1);
  });
});

describe('signing out without the refresh cookie', () => {
  it('ends the session the access cookie names', async () => {
    const app = await startApp();
    const { browser, user, access } = await owner(app);
    browser.cookies.delete('refresh');

    expect((await browser.send('POST', '/api/auth/logout')).statusCode).toBe(204);

    const again = await app.inject({ url: '/api/auth/me', cookies: { access } });
    expect(again.statusCode).toBe(401);
    expect(await liveFamilies(user.id)).toBe(0);
    expect(await audits(user.id)).toEqual(['auth.login', 'auth.logout']);
  });

  it('records the end once when it happens twice', async () => {
    const app = await startApp();
    const { user, access } = await owner(app);
    const stale = () => {
      const browser = client(app);
      browser.cookies.set('access', access);
      return browser.send('POST', '/api/auth/logout');
    };

    expect((await stale()).statusCode).toBe(204);
    expect((await stale()).statusCode).toBe(204);

    expect(await audits(user.id)).toEqual(['auth.login', 'auth.logout']);
  });

  it('changes nothing with no cookie at all, or a forged one', async () => {
    const app = await startApp();
    const { user } = await owner(app);
    const forged = client(app);
    forged.cookies.set('access', 'not.a.token');

    expect((await client(app).send('POST', '/api/auth/logout')).statusCode).toBe(204);
    expect((await forged.send('POST', '/api/auth/logout')).statusCode).toBe(204);

    expect(await liveFamilies(user.id)).toBe(1);
    expect(await audits(user.id)).toEqual(['auth.login']);
  });
});
