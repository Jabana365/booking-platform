import { createHash, randomUUID } from 'node:crypto';
import type { StaffDto } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import type { $Enums } from '../src/generated/prisma/client.js';
import { newRefreshToken } from '../src/modules/auth/tokens.js';
import { StaffRepository } from '../src/modules/staff/repository.js';
import { createStaffService } from '../src/modules/staff/service.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createTenant } from './factories.js';
import {
  client,
  createLogin,
  signIn,
  startApp,
  testPassword,
  whileUncommitted,
} from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const DAY_MS = 24 * 60 * 60 * 1000;
const profileUrl = '/api/tenant';
const url = '/api/tenant/staff';
const unauthenticated = { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } };
const forbidden = {
  error: { code: 'FORBIDDEN', message: 'You do not have access to this resource' },
};
const notFound = { error: { code: 'NOT_FOUND', message: 'Staff user not found' } };
const taken = { error: { code: 'CONFLICT', message: 'Email already in use' } };

type Browser = ReturnType<typeof client>;

async function sessionOf(app: FastifyInstance, email: string) {
  const { browser, response } = await signIn(app, email);
  expect(response.statusCode).toBe(200);
  return {
    browser,
    access: browser.cookies.get('access') ?? '',
    refresh: browser.cookies.get('refresh') ?? '',
  };
}

async function signedIn(app: FastifyInstance, role: $Enums.Role, tenantId: string | null) {
  const user = await createLogin(prisma, { tenantId, role });
  return { user, ...(await sessionOf(app, user.email)) };
}

async function business(app: FastifyInstance) {
  const tenant = await createTenant(prisma);
  const owner = await signedIn(app, 'TENANT_OWNER', tenant.id);
  const staff = await signedIn(app, 'TENANT_STAFF', tenant.id);
  return { tenant, owner, staff };
}

function newStaff() {
  return { email: `staff-${randomUUID()}@example.com`, name: 'Sam Staff', password: testPassword };
}

const setDisabled = (browser: Browser, userId: string, disabled: boolean) =>
  browser.send('PATCH', `${url}/${userId}`, { disabled });

const me = (app: FastifyInstance, access: string) =>
  app.inject({ url: '/api/auth/me', cookies: { access } });

const refreshWith = async (app: FastifyInstance, token: string) => {
  const browser = client(app);
  browser.cookies.set('refresh', token);
  return browser.send('POST', '/api/auth/refresh');
};

const logIn = (app: FastifyInstance, email: string) =>
  client(app).send('POST', '/api/auth/login', { email, password: testPassword });

const userRow = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });

const tokensOf = (userId: string) => prisma.refreshToken.findMany({ where: { userId } });

const unrevoked = (userId: string) =>
  prisma.refreshToken.count({ where: { userId, revokedAt: null } });

const staffAudit = (entityId: string) =>
  prisma.auditLog.findMany({
    where: { entityId, action: { startsWith: 'staff.' } },
    orderBy: { id: 'asc' },
  });

const newSession = (userId: string, familyId: string, hash = newRefreshToken().hash) => ({
  data: { userId, familyId, tokenHash: hash, expiresAt: new Date(Date.now() + DAY_MS) },
});

function dtoOf(user: Awaited<ReturnType<typeof userRow>>): StaffDto {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    disabled: user.disabledAt !== null,
    createdAt: user.createdAt.toISOString(),
  };
}

describe('the tenant profile', () => {
  it.each<$Enums.Role>(['TENANT_OWNER', 'TENANT_STAFF'])(
    'gives a %s their own tenant and no other, whatever the request says',
    async (role) => {
      const app = await startApp();
      const tenant = await createTenant(prisma);
      const other = await createTenant(prisma);
      const { browser, access } = await signedIn(app, role, tenant.id);
      const expected = {
        tenant: {
          id: tenant.id,
          slug: tenant.slug,
          name: tenant.name,
          status: 'ACTIVE',
          contactEmail: tenant.contactEmail,
          timezone: 'UTC',
          currency: 'USD',
          createdAt: tenant.createdAt.toISOString(),
        },
      };

      const response = await browser.get(profileUrl);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(expected);

      const steered = await app.inject({
        url: `${profileUrl}?tenantId=${other.id}`,
        cookies: { access },
        headers: { 'x-tenant-id': other.id },
      });
      expect(steered.json()).toEqual(expected);
    },
  );

  it('refuses a SUPER_ADMIN, who has no tenant', async () => {
    const { browser } = await signedIn(await startApp(), 'SUPER_ADMIN', null);
    const response = await browser.get(profileUrl);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual(forbidden);
  });

  it('refuses an anonymous caller', async () => {
    const response = await client(await startApp()).get(profileUrl);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(unauthenticated);
  });
});

describe('who may manage staff', () => {
  const routes: [string, (browser: Browser, staffId: string) => ReturnType<Browser['get']>][] = [
    ['list', (browser) => browser.get(url)],
    ['create', (browser) => browser.send('POST', url, newStaff())],
    ['disable', (browser, staffId) => setDisabled(browser, staffId, true)],
  ];

  async function expectUntouched(tenantId: string, staffId: string) {
    expect(await prisma.user.count({ where: { tenantId } })).toBe(3);
    expect((await userRow(staffId)).disabledAt).toBeNull();
    const changes = { tenantId, action: { startsWith: 'staff.' } };
    expect(await prisma.auditLog.count({ where: changes })).toBe(0);
  }

  it.each(routes)('refuses staff: %s', async (_name, call) => {
    const app = await startApp();
    const { tenant, staff } = await business(app);
    const colleague = await signedIn(app, 'TENANT_STAFF', tenant.id);
    const response = await call(staff.browser, colleague.user.id);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual(forbidden);
    await expectUntouched(tenant.id, colleague.user.id);
  });

  it.each(routes)('refuses a SUPER_ADMIN: %s', async (_name, call) => {
    const app = await startApp();
    const { tenant, staff } = await business(app);
    await createLogin(prisma, { tenantId: tenant.id, role: 'TENANT_STAFF' });
    const root = await signedIn(app, 'SUPER_ADMIN', null);
    const response = await call(root.browser, staff.user.id);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual(forbidden);
    await expectUntouched(tenant.id, staff.user.id);
  });

  it.each(routes)('refuses an anonymous caller: %s', async (_name, call) => {
    const app = await startApp();
    const { tenant, staff } = await business(app);
    await createLogin(prisma, { tenantId: tenant.id, role: 'TENANT_STAFF' });
    const response = await call(client(app), staff.user.id);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(unauthenticated);
    await expectUntouched(tenant.id, staff.user.id);
  });
});

describe('listing staff', () => {
  it("returns the accounts of the caller's tenant, oldest first, and only public fields", async () => {
    const app = await startApp();
    const a = await business(app);
    const b = await business(app);
    const disabled = await createLogin(prisma, { tenantId: a.tenant.id, role: 'TENANT_STAFF' });
    await prisma.user.update({ where: { id: disabled.id }, data: { disabledAt: new Date() } });

    const response = await a.owner.browser.get(url);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      staff: [
        dtoOf(await userRow(a.owner.user.id)),
        dtoOf(await userRow(a.staff.user.id)),
        dtoOf(await userRow(disabled.id)),
      ],
    });

    const steered = await app.inject({
      url: `${url}?tenantId=${b.tenant.id}`,
      cookies: { access: a.owner.access },
      headers: { 'x-tenant-id': b.tenant.id },
    });
    expect(steered.json()).toEqual(response.json());
  });
});

describe("reaching for accounts that are not the owner's staff", () => {
  it.each([true, false])(
    "answers 404 for another tenant's staff and leaves them as they were (disabled: %s)",
    async (disabled) => {
      const app = await startApp();
      const a = await business(app);
      const b = await business(app);
      // Asking for the state the account is not in, so that a leak would show.
      if (!disabled) {
        await prisma.user.update({
          where: { id: b.staff.user.id },
          data: { disabledAt: new Date() },
        });
      }
      const before = await userRow(b.staff.user.id);
      const tokens = await tokensOf(b.staff.user.id);

      const response = await setDisabled(a.owner.browser, b.staff.user.id, disabled);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(notFound);
      expect(await userRow(b.staff.user.id)).toEqual(before);
      expect(await tokensOf(b.staff.user.id)).toEqual(tokens);
      expect(await staffAudit(b.staff.user.id)).toEqual([]);
      if (disabled) {
        expect((await me(app, b.staff.access)).statusCode).toBe(200);
        expect((await refreshWith(app, b.staff.refresh)).statusCode).toBe(200);
      }
    },
  );

  it.each([true, false])('answers 404 for the caller or another owner (%s)', async (disabled) => {
    const app = await startApp();
    const { tenant, owner } = await business(app);
    const partner = await signedIn(app, 'TENANT_OWNER', tenant.id);

    for (const target of [owner, partner]) {
      const before = await userRow(target.user.id);
      const tokens = await tokensOf(target.user.id);
      const response = await setDisabled(owner.browser, target.user.id, disabled);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(notFound);
      expect(await userRow(target.user.id)).toEqual(before);
      expect(await tokensOf(target.user.id)).toEqual(tokens);
      expect(await staffAudit(target.user.id)).toEqual([]);
      expect((await me(app, target.access)).statusCode).toBe(200);
    }
  });

  it('answers 404 for an id nobody has', async () => {
    const { owner } = await business(await startApp());
    const id = randomUUID();
    const response = await setDisabled(owner.browser, id, true);
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual(notFound);
    expect(await staffAudit(id)).toEqual([]);
  });
});

describe('creating staff', () => {
  it("creates a staff account in the owner's tenant that can log in", async () => {
    const app = await startApp();
    const { tenant, owner } = await business(app);
    const body = newStaff();
    const response = await owner.browser.send('POST', url, {
      ...body,
      email: ` ${body.email.toUpperCase()} `,
    });

    expect(response.statusCode).toBe(201);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: body.email } });
    expect(user).toMatchObject({ tenantId: tenant.id, role: 'TENANT_STAFF', disabledAt: null });
    expect(user.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(response.json()).toEqual({ staff: dtoOf(user) });
    expect(response.json().staff).toMatchObject({ name: body.name, disabled: false });

    const login = await logIn(app, body.email);
    expect(login.statusCode).toBe(200);
    expect(login.json().user).toMatchObject({ role: 'TENANT_STAFF', tenant: { id: tenant.id } });

    expect(await staffAudit(user.id)).toMatchObject([
      {
        tenantId: tenant.id,
        actorUserId: owner.user.id,
        action: 'staff.created',
        entityType: 'User',
        metadata: null,
      },
    ]);
  });

  it.each<[string, (otherTenantId: string) => object]>([
    ['a tenant id', (tenantId) => ({ tenantId })],
    ['a role', () => ({ role: 'TENANT_OWNER' })],
    ['a disabled flag', () => ({ disabled: true })],
    ['an id', () => ({ id: randomUUID() })],
    ['a password hash', () => ({ passwordHash: 'x' })],
    ['a short password', () => ({ password: 'short' })],
    ['an invalid email', () => ({ email: 'nobody' })],
    ['an empty name', () => ({ name: '  ' })],
  ])('rejects a body with %s', async (_name, change) => {
    const app = await startApp();
    const { tenant, owner } = await business(app);
    const other = await createTenant(prisma);
    const body = newStaff();
    const response = await owner.browser.send('POST', url, { ...body, ...change(other.id) });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('BAD_REQUEST');
    expect(await prisma.user.count({ where: { tenantId: tenant.id } })).toBe(2);
    expect(await prisma.user.count({ where: { tenantId: other.id } })).toBe(0);
    expect(await prisma.user.findUnique({ where: { email: body.email } })).toBeNull();
  });

  it.each<[string, 'a' | 'b']>([
    ['another tenant', 'b'],
    ['the same tenant', 'a'],
  ])('refuses an email already used in %s', async (_name, where) => {
    const app = await startApp();
    const businesses = { a: await business(app), b: await business(app) };
    const { tenant, owner } = businesses.a;
    const existing = await userRow(businesses[where].staff.user.id);
    const response = await owner.browser.send('POST', url, {
      ...newStaff(),
      email: existing.email.toUpperCase(),
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual(taken);
    expect(await userRow(existing.id)).toEqual(existing);
    expect(await prisma.user.count({ where: { tenantId: tenant.id } })).toBe(2);
    const changes = { tenantId: tenant.id, action: 'staff.created' };
    expect(await prisma.auditLog.count({ where: changes })).toBe(0);
  });
});

describe('disabling and enabling staff', () => {
  it('shuts the account out at once and does not bring its sessions back', async () => {
    const app = await startApp();
    const { tenant, owner, staff } = await business(app);
    // Never used while disabled: a refresh then would revoke the family by itself.
    const untouched = await sessionOf(app, staff.user.email);
    const colleague = await signedIn(app, 'TENANT_STAFF', tenant.id);

    const disabled = await setDisabled(owner.browser, staff.user.id, true);
    expect(disabled.statusCode).toBe(200);
    expect(disabled.json()).toEqual({ staff: dtoOf(await userRow(staff.user.id)) });
    expect(disabled.json().staff.disabled).toBe(true);
    expect(await unrevoked(staff.user.id)).toBe(0);
    expect((await me(app, staff.access)).statusCode).toBe(401);
    expect((await refreshWith(app, staff.refresh)).statusCode).toBe(401);
    expect((await logIn(app, staff.user.email)).statusCode).toBe(401);
    expect((await me(app, colleague.access)).statusCode).toBe(200);
    expect((await me(app, owner.access)).statusCode).toBe(200);
    expect(await unrevoked(colleague.user.id)).toBe(1);

    const enabled = await setDisabled(owner.browser, staff.user.id, false);
    expect(enabled.statusCode).toBe(200);
    expect(enabled.json().staff).toMatchObject({ id: staff.user.id, disabled: false });
    expect((await me(app, untouched.access)).statusCode).toBe(401);
    expect((await refreshWith(app, untouched.refresh)).statusCode).toBe(401);
    expect((await logIn(app, staff.user.email)).statusCode).toBe(200);

    const change = { tenantId: tenant.id, actorUserId: owner.user.id, entityType: 'User' };
    expect(await staffAudit(staff.user.id)).toMatchObject([
      { ...change, action: 'staff.disabled', metadata: null },
      { ...change, action: 'staff.enabled', metadata: null },
    ]);
  });

  it.each([true, false])('changes nothing when disabled is already %s', async (disabled) => {
    const app = await startApp();
    const { owner, staff } = await business(app);
    if (disabled) await setDisabled(owner.browser, staff.user.id, true);
    const before = await userRow(staff.user.id);
    const audit = await staffAudit(staff.user.id);

    const response = await setDisabled(owner.browser, staff.user.id, disabled);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ staff: dtoOf(before) });
    expect(await userRow(staff.user.id)).toEqual(before);
    expect(await staffAudit(staff.user.id)).toEqual(audit);
    if (!disabled) expect((await me(app, staff.access)).statusCode).toBe(200);
  });

  it('records the id as stored, however the path spelled it', async () => {
    const { owner, staff } = await business(await startApp());
    const response = await setDisabled(owner.browser, staff.user.id.toUpperCase(), true);
    expect(response.statusCode).toBe(200);
    expect(await staffAudit(staff.user.id)).toMatchObject([{ action: 'staff.disabled' }]);
  });

  it.each<[string, string | null, object]>([
    ['an id that is not a UUID', 'abc', { disabled: true }],
    ['no body fields', null, {}],
    ['a flag that is not a boolean', null, { disabled: 'true' }],
    ['a role', null, { disabled: true, role: 'TENANT_OWNER' }],
    ['a tenant id', null, { disabled: true, tenantId: randomUUID() }],
  ])('rejects %s', async (_name, id, body) => {
    const app = await startApp();
    const { owner, staff } = await business(app);
    const before = await userRow(staff.user.id);
    const response = await owner.browser.send('PATCH', `${url}/${id ?? staff.user.id}`, body);
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('BAD_REQUEST');
    expect(await userRow(staff.user.id)).toEqual(before);
  });

  // A login takes its user row before it creates the session, and holds it until both commit. The
  // disable has to want that row before it revokes, or the new session is not there to be revoked.
  it('revokes a session that a login was still creating', async () => {
    const app = await startApp();
    const { owner, staff } = await business(app);
    const familyId = randomUUID();
    const { response, waited } = await whileUncommitted(
      prisma,
      async (tx) => {
        await tx.user.updateMany({
          where: { id: staff.user.id, disabledAt: null },
          data: { updatedAt: new Date() },
        });
        await tx.refreshToken.create(newSession(staff.user.id, familyId));
      },
      () => setDisabled(owner.browser, staff.user.id, true),
    );
    expect(response.statusCode).toBe(200);
    const rows = await prisma.refreshToken.findMany({ where: { familyId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.revokedAt).not.toBeNull();
    expect(waited).toBe(true);
  });

  // A refresh takes no user row, so a successor it is still inserting escapes the revocation. The
  // family has to die with the older rows.
  it('keeps a session dead that a refresh was rotating', async () => {
    const app = await startApp();
    const { owner, staff } = await business(app);
    const tokenHash = createHash('sha256').update(staff.refresh).digest('hex');
    const { familyId } = await prisma.refreshToken.findUniqueOrThrow({ where: { tokenHash } });
    const successor = newRefreshToken();
    const { response, waited } = await whileUncommitted(
      prisma,
      async (tx) => {
        await tx.refreshToken.update({ where: { tokenHash }, data: { rotatedAt: new Date() } });
        await tx.refreshToken.create(newSession(staff.user.id, familyId, successor.hash));
      },
      () => setDisabled(owner.browser, staff.user.id, true),
    );
    expect(response.statusCode).toBe(200);
    expect(waited).toBe(true);
    expect((await setDisabled(owner.browser, staff.user.id, false)).statusCode).toBe(200);
    expect((await refreshWith(app, successor.token)).statusCode).toBe(401);
  });

  it('does not show the user as disabled before their sessions are revoked with them', async () => {
    const app = await startApp();
    const { owner, staff } = await business(app);
    const { response, waited } = await whileUncommitted(
      prisma,
      (tx) =>
        tx.refreshToken.updateMany({
          where: { userId: staff.user.id },
          data: { updatedAt: new Date() },
        }),
      () => setDisabled(owner.browser, staff.user.id, true),
      async () => expect((await userRow(staff.user.id)).disabledAt).toBeNull(),
    );
    expect(waited).toBe(true);
    expect(response.statusCode).toBe(200);
    expect((await userRow(staff.user.id)).disabledAt).not.toBeNull();
    expect(await unrevoked(staff.user.id)).toBe(0);
  });

  it('records a change once when another request has just made it', async () => {
    const app = await startApp();
    const { owner, staff } = await business(app);
    const { response, waited } = await whileUncommitted(
      prisma,
      (tx) => tx.user.update({ where: { id: staff.user.id }, data: { disabledAt: new Date() } }),
      () => setDisabled(owner.browser, staff.user.id, true),
    );
    expect(waited).toBe(true);
    expect(response.statusCode).toBe(200);
    expect(response.json().staff.disabled).toBe(true);
    expect(await staffAudit(staff.user.id)).toEqual([]);
  });
});

// The routes cannot show that the repository holds the line by itself, so it is asked directly.
describe('the repository', () => {
  async function two() {
    const app = await startApp();
    const a = await business(app);
    const b = await business(app);
    const repository = new StaffRepository(prisma, {
      tenantId: a.tenant.id,
      userId: a.owner.user.id,
    });
    return { a, b, repository };
  }

  it("reads only its own tenant's accounts, without password hashes", async () => {
    const { a, b, repository } = await two();
    expect((await repository.findTenant()).id).toBe(a.tenant.id);
    const listed = await repository.list();
    expect(listed.map((user) => user.id)).toEqual([a.owner.user.id, a.staff.user.id]);
    expect(listed.every((user) => !('passwordHash' in user))).toBe(true);
    expect((await repository.findStaff(a.staff.user.id))?.id).toBe(a.staff.user.id);
    expect(await repository.findStaff(b.staff.user.id)).toBeNull();
    expect(await repository.findStaff(a.owner.user.id)).toBeNull();
  });

  it('writes and revokes nothing outside its tenant staff', async () => {
    const { a, b, repository } = await two();
    for (const { user } of [b.staff, b.owner, a.owner]) {
      const before = await userRow(user.id);
      expect(await repository.setDisabled(user.id, true)).toBe(false);
      expect(await userRow(user.id)).toEqual(before);
      expect(await unrevoked(user.id)).toBe(1);
    }
  });

  it('creates staff in its own tenant whatever else it is handed', async () => {
    const { a, b, repository } = await two();
    const handed = {
      email: newStaff().email,
      name: 'Sam Staff',
      passwordHash: 'x',
      tenantId: b.tenant.id,
      role: 'TENANT_OWNER' as const,
    };
    const created = await repository.create(handed);
    expect(await userRow(created.id)).toMatchObject({
      tenantId: a.tenant.id,
      role: 'TENANT_STAFF',
    });
    expect(created).not.toHaveProperty('passwordHash');
  });
});

describe('the service', () => {
  const calls: [string, (service: ReturnType<typeof createStaffService>) => Promise<unknown>][] = [
    ['list', (service) => service.list()],
    ['create', (service) => service.create(newStaff())],
    ['disable', (service) => service.setDisabled(randomUUID(), true)],
  ];

  // The route guard is not the only thing that keeps staff accounts to the owner.
  describe.each<$Enums.Role>(['TENANT_STAFF', 'SUPER_ADMIN'])('refuses a %s', (role) => {
    it.each(calls)('by itself: %s', async (_name, call) => {
      const tenant = await createTenant(prisma);
      const context = { tenantId: tenant.id, userId: randomUUID() };
      const service = createStaffService(prisma, context, role);
      await expect(call(service)).rejects.toMatchObject({ statusCode: 403 });
      expect(await prisma.user.count({ where: { tenantId: tenant.id } })).toBe(0);
    });
  });
});
