import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { verifyPassword } from '../src/modules/auth/password.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { seedSuperAdmin } from '../src/scripts/seed-superadmin.js';
import { createTenant } from './factories.js';
import { createLogin, signIn, startApp, testPassword } from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const adminEmail = () => `admin-${randomUUID()}@example.com`;
const userByEmail = (email: string) => prisma.user.findUniqueOrThrow({ where: { email } });
const seedAudit = (entityId: string) =>
  prisma.auditLog.findMany({ where: { entityId, action: 'user.superadmin_seeded' } });

describe('seedSuperAdmin', () => {
  it('creates a super admin who can log in', async () => {
    const email = adminEmail();
    await expect(seedSuperAdmin(prisma, { email, password: testPassword })).resolves.toBe(
      'created',
    );
    const user = await userByEmail(email);
    expect(user).toMatchObject({ role: 'SUPER_ADMIN', tenantId: null, disabledAt: null });
    await expect(verifyPassword(user.passwordHash, testPassword)).resolves.toBe(true);
    expect(await seedAudit(user.id)).toMatchObject([
      { tenantId: null, actorUserId: null, entityType: 'User', metadata: null },
    ]);

    const { response } = await signIn(await startApp(), email);
    expect(response.statusCode).toBe(200);
    expect(response.json().user).toMatchObject({ role: 'SUPER_ADMIN', tenant: null });
  });

  it('leaves an existing super admin as it is, password included', async () => {
    const email = adminEmail();
    await seedSuperAdmin(prisma, { email, password: testPassword });
    const before = await userByEmail(email);
    await expect(seedSuperAdmin(prisma, { email, password: randomUUID() })).resolves.toBe('exists');
    expect(await userByEmail(email)).toEqual(before);
    expect(await seedAudit(before.id)).toHaveLength(1);
  });

  it.each(['TENANT_OWNER', 'TENANT_STAFF'] as const)(
    'refuses an email that belongs to a %s',
    async (role) => {
      const tenant = await createTenant(prisma);
      const user = await createLogin(prisma, { tenantId: tenant.id, role });
      await expect(
        seedSuperAdmin(prisma, { email: user.email, password: randomUUID() }),
      ).rejects.toThrow('SUPERADMIN_EMAIL belongs to an account that is not a super admin');
      expect(await userByEmail(user.email)).toEqual(user);
      expect(await seedAudit(user.id)).toEqual([]);
    },
  );
});
