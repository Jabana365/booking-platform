import { randomUUID } from 'node:crypto';
import type { TenantDto } from '@booking/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import type { $Enums } from '../src/generated/prisma/client.js';
import { newRefreshToken } from '../src/modules/auth/tokens.js';
import { createTenantService, toStaffDto, toTenantDto } from '../src/modules/tenants/service.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createTenant } from './factories.js';
import {
  client,
  createLogin,
  noCache,
  signIn,
  startApp,
  testPassword,
  whileUncommitted,
} from './helpers.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());

const DAY_MS = 24 * 60 * 60 * 1000;
const url = '/api/admin/tenants';
const unauthenticated = { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } };
const forbidden = {
  error: { code: 'FORBIDDEN', message: 'You do not have access to this resource' },
};
const taken = { error: { code: 'CONFLICT', message: 'Slug or email already in use' } };

type Browser = ReturnType<typeof client>;

async function signedIn(app: FastifyInstance, role: $Enums.Role, tenantId: string | null) {
  const user = await createLogin(prisma, { tenantId, role });
  return { user, ...(await sessionOf(app, user.email)) };
}

async function sessionOf(app: FastifyInstance, email: string) {
  const { browser, response } = await signIn(app, email);
  expect(response.statusCode).toBe(200);
  return { browser, access: browser.cookies.get('access') ?? '' };
}

const superAdmin = (app: FastifyInstance) => signedIn(app, 'SUPER_ADMIN', null);

function newTenant() {
  const id = randomUUID();
  return {
    slug: `t-${id}`,
    name: 'Dune Trips',
    contactEmail: `contact-${id}@example.com`,
    owner: { email: `owner-${id}@example.com`, name: 'Olive Owner', password: testPassword },
  };
}

const setStatus = (browser: Browser, tenantId: string, status: $Enums.TenantStatus) =>
  browser.send('PATCH', `${url}/${tenantId}`, { status });

const me = (app: FastifyInstance, access: string) =>
  app.inject({ url: '/api/auth/me', cookies: { access } });

const logIn = (app: FastifyInstance, email: string) =>
  client(app).send('POST', '/api/auth/login', { email, password: testPassword });

const tenantTokens = (tenantId: string) =>
  prisma.refreshToken.findMany({ where: { user: { tenantId } } });

const statusChanges = (tenantId: string) =>
  prisma.auditLog.findMany({
    where: { tenantId, action: 'tenant.status_changed' },
    orderBy: { id: 'asc' },
  });

async function expectNothingCreated(body: { slug: string; owner: { email: string } }) {
  expect(await prisma.tenant.findUnique({ where: { slug: body.slug } })).toBeNull();
  expect(await prisma.user.findUnique({ where: { email: body.owner.email } })).toBeNull();
}

describe('who may provision', () => {
  const routes: [string, (browser: Browser, tenantId: string) => ReturnType<Browser['get']>][] = [
    ['create', (browser) => browser.send('POST', url, newTenant())],
    ['list', (browser) => browser.get(url)],
    ['change status', (browser, tenantId) => setStatus(browser, tenantId, 'SUSPENDED')],
  ];

  it.each(routes)('refuses an anonymous caller: %s', async (_name, call) => {
    const app = await startApp();
    const tenant = await createTenant(prisma);
    const response = await call(client(app), tenant.id);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(unauthenticated);
    expect(await prisma.tenant.findUnique({ where: { id: tenant.id } })).toEqual(tenant);
  });

  describe.each<$Enums.Role>(['TENANT_OWNER', 'TENANT_STAFF'])('a %s', (role) => {
    it.each(routes)('is refused: %s', async (_name, call) => {
      const app = await startApp();
      const tenant = await createTenant(prisma);
      const { user, browser } = await signedIn(app, role, tenant.id);
      const response = await call(browser, tenant.id);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual(forbidden);
      expect(await prisma.tenant.findUnique({ where: { id: tenant.id } })).toEqual(tenant);
      // Signing in is the only thing this account has done.
      expect(await prisma.auditLog.count({ where: { actorUserId: user.id } })).toBe(1);
    });
  });

  // The route guard is not the only thing between a tenant account and other tenants' data.
  it.each<$Enums.Role>(['TENANT_OWNER', 'TENANT_STAFF'])(
    'is also enforced by the service against a %s',
    (role) => {
      const principal = { userId: randomUUID(), sessionId: randomUUID(), role, tenantId: null };
      expect(() => createTenantService(prisma, principal, noCache)).toThrow(
        expect.objectContaining({ statusCode: 403 }),
      );
    },
  );
});

describe('creating a tenant', () => {
  it('creates an active tenant with its owner, who can log in', async () => {
    const app = await startApp();
    const root = await superAdmin(app);
    const body = newTenant();
    const response = await root.browser.send('POST', url, {
      ...body,
      contactEmail: ` ${body.contactEmail.toUpperCase()} `,
      owner: { ...body.owner, email: ` ${body.owner.email.toUpperCase()} ` },
    });

    expect(response.statusCode).toBe(201);
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: body.slug } });
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: body.owner.email } });
    expect(response.json()).toEqual({
      tenant: {
        id: tenant.id,
        slug: body.slug,
        name: body.name,
        status: 'ACTIVE',
        contactEmail: body.contactEmail,
        timezone: 'UTC',
        currency: 'USD',
        brandColor: null,
        createdAt: tenant.createdAt.toISOString(),
      },
      owner: {
        id: owner.id,
        email: body.owner.email,
        name: body.owner.name,
        role: 'TENANT_OWNER',
        disabled: false,
        createdAt: owner.createdAt.toISOString(),
      },
    });
    expect(tenant.status).toBe('ACTIVE');
    expect(owner).toMatchObject({ tenantId: tenant.id, role: 'TENANT_OWNER', disabledAt: null });
    expect(owner.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);

    const login = await logIn(app, body.owner.email);
    expect(login.statusCode).toBe(200);
    expect(login.json().user).toMatchObject({ role: 'TENANT_OWNER', tenant: { id: tenant.id } });

    const audit = await prisma.auditLog.findMany({
      where: { tenantId: tenant.id, action: 'tenant.created' },
    });
    expect(audit).toMatchObject([
      { actorUserId: root.user.id, entityType: 'Tenant', entityId: tenant.id, metadata: null },
    ]);
  });

  it('keeps the time zone and currency that were asked for', async () => {
    const root = await superAdmin(await startApp());
    const response = await root.browser.send('POST', url, {
      ...newTenant(),
      timezone: 'Asia/Dubai',
      currency: 'AED',
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().tenant).toMatchObject({ timezone: 'Asia/Dubai', currency: 'AED' });
  });

  it('refuses a slug that is in use and leaves no owner behind', async () => {
    const root = await superAdmin(await startApp());
    const existing = await createTenant(prisma);
    const body = { ...newTenant(), slug: existing.slug };
    const response = await root.browser.send('POST', url, body);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual(taken);
    expect(await prisma.user.findUnique({ where: { email: body.owner.email } })).toBeNull();
    expect(await prisma.auditLog.count({ where: { actorUserId: root.user.id } })).toBe(1);
  });

  it('refuses an owner email already in use in another case and creates no tenant', async () => {
    const root = await superAdmin(await startApp());
    const existing = await createLogin(prisma, {
      tenantId: (await createTenant(prisma)).id,
      role: 'TENANT_STAFF',
    });
    const body = newTenant();
    const response = await root.browser.send('POST', url, {
      ...body,
      owner: { ...body.owner, email: existing.email.toUpperCase() },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual(taken);
    expect(await prisma.tenant.findUnique({ where: { slug: body.slug } })).toBeNull();
    expect(await prisma.auditLog.count({ where: { actorUserId: root.user.id } })).toBe(1);
  });

  it.each<[string, (body: ReturnType<typeof newTenant>) => object]>([
    ['a status', (body) => ({ ...body, status: 'SUSPENDED' })],
    ['an owner role', (body) => ({ ...body, owner: { ...body.owner, role: 'SUPER_ADMIN' } })],
    ['an owner tenant id', (body) => ({ ...body, owner: { ...body.owner, tenantId: null } })],
    ['an id', (body) => ({ ...body, id: randomUUID() })],
    ['a slug that is not a path segment', (body) => ({ ...body, slug: `${body.slug}/x` })],
    ['a short password', (body) => ({ ...body, owner: { ...body.owner, password: 'short' } })],
  ])('rejects a body with %s', async (_name, change) => {
    const root = await superAdmin(await startApp());
    const body = newTenant();
    const response = await root.browser.send('POST', url, change(body));
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('BAD_REQUEST');
    await expectNothingCreated(body);
  });
});

describe('listing tenants', () => {
  it('returns every tenant and only its public fields', async () => {
    const root = await superAdmin(await startApp());
    const created = [await createTenant(prisma), await createTenant(prisma)];
    const response = await root.browser.get(url);
    expect(response.statusCode).toBe(200);
    const { tenants } = response.json<{ tenants: TenantDto[] }>();
    for (const tenant of created) {
      expect(tenants.find((listed) => listed.id === tenant.id)).toEqual({
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        status: 'ACTIVE',
        contactEmail: tenant.contactEmail,
        timezone: 'UTC',
        currency: 'USD',
        brandColor: null,
        createdAt: tenant.createdAt.toISOString(),
      });
    }
  });
});

// Later modules pass whole records, so the mappers must not forward what they were handed.
describe('mappers', () => {
  it('pick the tenant and staff fields one by one', async () => {
    const tenant = await createTenant(prisma);
    const user = await createLogin(prisma, { tenantId: tenant.id, role: 'TENANT_STAFF' });
    expect(Object.keys(toTenantDto(tenant)).sort()).toEqual(
      [
        'brandColor',
        'contactEmail',
        'createdAt',
        'currency',
        'id',
        'name',
        'slug',
        'status',
        'timezone',
      ].sort(),
    );
    expect(toStaffDto({ ...user, disabledAt: new Date() })).toEqual({
      id: user.id,
      email: user.email,
      name: user.name,
      role: 'TENANT_STAFF',
      disabled: true,
      createdAt: user.createdAt.toISOString(),
    });
  });
});

describe('changing a tenant status', () => {
  it('shuts a suspended tenant out and does not bring its sessions back', async () => {
    const app = await startApp();
    const root = await superAdmin(app);
    const tenant = await createTenant(prisma);
    const owner = await signedIn(app, 'TENANT_OWNER', tenant.id);
    // Never used while suspended: a refresh then would revoke the family by itself.
    const untouched = await sessionOf(app, owner.user.email);
    const staff = await signedIn(app, 'TENANT_STAFF', tenant.id);
    const bystander = await signedIn(app, 'TENANT_OWNER', (await createTenant(prisma)).id);

    const suspended = await setStatus(root.browser, tenant.id, 'SUSPENDED');
    expect(suspended.statusCode).toBe(200);
    expect(suspended.json()).toEqual({
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        status: 'SUSPENDED',
        contactEmail: tenant.contactEmail,
        timezone: 'UTC',
        currency: 'USD',
        brandColor: null,
        createdAt: tenant.createdAt.toISOString(),
      },
    });
    const rows = await tenantTokens(tenant.id);
    expect(rows).toHaveLength(3);
    expect(rows.filter((row) => row.revokedAt === null)).toEqual([]);

    expect((await me(app, owner.access)).statusCode).toBe(401);
    expect((await me(app, staff.access)).statusCode).toBe(401);
    expect((await owner.browser.send('POST', '/api/auth/refresh')).statusCode).toBe(401);
    expect((await logIn(app, owner.user.email)).statusCode).toBe(401);
    expect((await me(app, bystander.access)).statusCode).toBe(200);
    expect((await me(app, root.access)).statusCode).toBe(200);

    const reactivated = await setStatus(root.browser, tenant.id, 'ACTIVE');
    expect(reactivated.statusCode).toBe(200);
    expect(reactivated.json().tenant.status).toBe('ACTIVE');
    expect((await me(app, untouched.access)).statusCode).toBe(401);
    expect((await untouched.browser.send('POST', '/api/auth/refresh')).statusCode).toBe(401);
    expect((await staff.browser.send('POST', '/api/auth/refresh')).statusCode).toBe(401);
    expect((await logIn(app, owner.user.email)).statusCode).toBe(200);
    expect((await bystander.browser.send('POST', '/api/auth/refresh')).statusCode).toBe(200);

    expect(await statusChanges(tenant.id)).toMatchObject([
      {
        actorUserId: root.user.id,
        entityType: 'Tenant',
        entityId: tenant.id,
        metadata: { from: 'ACTIVE', to: 'SUSPENDED' },
      },
      { actorUserId: root.user.id, metadata: { from: 'SUSPENDED', to: 'ACTIVE' } },
    ]);
  });

  // A login takes its user row, then re-reads the tenant status. One that has read ACTIVE holds the
  // row until its session commits, so the suspension has to want that row before it revokes.
  it('revokes a session that a login was still creating', async () => {
    const app = await startApp();
    const root = await superAdmin(app);
    const tenant = await createTenant(prisma);
    const user = await createLogin(prisma, { tenantId: tenant.id, role: 'TENANT_STAFF' });
    const familyId = randomUUID();
    const { response, waited } = await whileUncommitted(
      prisma,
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
      () => setStatus(root.browser, tenant.id, 'SUSPENDED'),
    );
    expect(response.statusCode).toBe(200);
    const rows = await prisma.refreshToken.findMany({ where: { familyId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.revokedAt).not.toBeNull();
    expect(waited).toBe(true);
  });

  it('records nothing when the status is already the one asked for', async () => {
    const app = await startApp();
    const root = await superAdmin(app);
    const tenant = await createTenant(prisma);
    const response = await setStatus(root.browser, tenant.id, 'ACTIVE');
    expect(response.statusCode).toBe(200);
    expect(response.json().tenant.status).toBe('ACTIVE');
    expect(await prisma.tenant.findUnique({ where: { id: tenant.id } })).toEqual(tenant);
    expect(await statusChanges(tenant.id)).toEqual([]);
  });

  it('records a change once when two requests make it together', async () => {
    const app = await startApp();
    const root = await superAdmin(app);
    const tenant = await createTenant(prisma);
    const { response, waited } = await whileUncommitted(
      prisma,
      (tx) => tx.tenant.update({ where: { id: tenant.id }, data: { status: 'SUSPENDED' } }),
      () => setStatus(root.browser, tenant.id, 'SUSPENDED'),
    );
    expect(response.statusCode).toBe(200);
    expect(response.json().tenant.status).toBe('SUSPENDED');
    expect(waited).toBe(true);
    expect(await statusChanges(tenant.id)).toEqual([]);
  });

  it('answers 404 for a tenant that does not exist', async () => {
    const root = await superAdmin(await startApp());
    const id = randomUUID();
    const response = await setStatus(root.browser, id, 'SUSPENDED');
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Tenant not found' } });
    expect(await prisma.auditLog.count({ where: { entityId: id } })).toBe(0);
  });

  it.each<[string, string, object]>([
    ['an id that is not a UUID', 'abc', { status: 'SUSPENDED' }],
    ['an unknown status', '', { status: 'DELETED' }],
    ['an extra field', '', { status: 'SUSPENDED', name: 'Renamed' }],
    ['no status', '', {}],
  ])('rejects %s', async (_name, id, body) => {
    const root = await superAdmin(await startApp());
    const tenant = await createTenant(prisma);
    const response = await root.browser.send('PATCH', `${url}/${id || tenant.id}`, body);
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('BAD_REQUEST');
    expect(await prisma.tenant.findUnique({ where: { id: tenant.id } })).toEqual(tenant);
  });
});
