import { describe, expect, it, vi } from 'vitest';
import {
  createStaffSchema,
  createTenantSchema,
  idParamsSchema,
  slugSchema,
  updateStaffSchema,
  updateTenantStatusSchema,
} from './index.js';

const staff = { email: 'staff@example.com', name: 'Amal', password: 'p'.repeat(12) };
const tenant = {
  slug: 'desert-tours',
  name: 'Desert Tours',
  contactEmail: 'hello@example.com',
  owner: staff,
};

describe('slugSchema', () => {
  it.each(['abc', '123', 'a-b', 'desert-tours-2', 'a'.repeat(48)])('accepts %j', (value) => {
    expect(slugSchema.parse(value)).toBe(value);
  });

  // Nothing is trimmed or lowercased: the database CHECK sees exactly what was sent.
  it.each([
    'ab',
    'a'.repeat(49),
    'Desert',
    'a--b',
    '-abc',
    'abc-',
    'a b',
    ' abc',
    'abc\n',
    'a_b',
    'a/b',
    'café',
  ])('rejects %j', (value) => {
    expect(slugSchema.safeParse(value).success).toBe(false);
  });
});

describe('createStaffSchema', () => {
  it('normalises the email and name', () => {
    expect(
      createStaffSchema.parse({ ...staff, email: ' Staff@Example.com ', name: ' Amal ' }),
    ).toEqual(staff);
  });

  it.each(['tenantId', 'role'])('rejects %s from the request', (key) => {
    expect(createStaffSchema.safeParse({ ...staff, [key]: crypto.randomUUID() }).success).toBe(
      false,
    );
  });

  it('applies the new-password rules', () => {
    expect(createStaffSchema.safeParse({ ...staff, password: 'p'.repeat(11) }).success).toBe(false);
  });
});

describe('updateStaffSchema', () => {
  it('takes a boolean and nothing else', () => {
    expect(updateStaffSchema.parse({ disabled: false })).toEqual({ disabled: false });
    expect(updateStaffSchema.safeParse({ disabled: 'false' }).success).toBe(false);
    expect(updateStaffSchema.safeParse({}).success).toBe(false);
    expect(updateStaffSchema.safeParse({ disabled: true, role: 'TENANT_OWNER' }).success).toBe(
      false,
    );
  });
});

describe('createTenantSchema', () => {
  it('defaults the timezone and currency', () => {
    expect(createTenantSchema.parse(tenant)).toEqual({
      ...tenant,
      timezone: 'UTC',
      currency: 'USD',
    });
  });

  it('normalises the contact and owner emails', () => {
    const parsed = createTenantSchema.parse({
      ...tenant,
      contactEmail: ' Hello@Example.com ',
      owner: { ...staff, email: 'STAFF@example.com' },
    });
    expect(parsed.contactEmail).toBe('hello@example.com');
    expect(parsed.owner.email).toBe('staff@example.com');
  });

  // The last three are current names that Intl.DateTimeFormat renames to their old aliases.
  it.each(['UTC', 'Asia/Dubai', 'Asia/Kolkata', 'Europe/Kyiv', 'America/Argentina/Buenos_Aires'])(
    'accepts timezone %s as it is',
    (timezone) => {
      expect(createTenantSchema.parse({ ...tenant, timezone }).timezone).toBe(timezone);
    },
  );

  it.each([
    ['utc', 'UTC'],
    ['asia/dubai', 'Asia/Dubai'],
    ['ASIA/KOLKATA', 'Asia/Kolkata'],
    ['europe/kyiv', 'Europe/Kyiv'],
    ['america/argentina/buenos_aires', 'America/Argentina/Buenos_Aires'],
  ])('capitalises timezone %s as %s', (sent, stored) => {
    expect(createTenantSchema.parse({ ...tenant, timezone: sent }).timezone).toBe(stored);
  });

  // PostgreSQL reads '+04:00' with the opposite sign to JavaScript.
  const notZoneNames = ['+04:00', '-0500', '+04', 'EST', 'GMT', 'GMT+4'];
  it.each([...notZoneNames, 'Mars/Base', 'Asia/Dubai ', ''])('rejects timezone %j', (timezone) => {
    const result = createTenantSchema.safeParse({ ...tenant, timezone });
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([['timezone']]);
  });

  it('leaves capitalisation to the API where the browser has no Temporal', () => {
    vi.stubGlobal('Temporal', undefined);
    try {
      expect(createTenantSchema.parse({ ...tenant, timezone: 'asia/dubai' }).timezone).toBe(
        'asia/dubai',
      );
      for (const timezone of [...notZoneNames, 'Mars/Base']) {
        expect(createTenantSchema.safeParse({ ...tenant, timezone }).success).toBe(false);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('accepts currency AED', () => {
    expect(createTenantSchema.parse({ ...tenant, currency: 'AED' }).currency).toBe('AED');
  });

  it.each(['ZZZ', 'aed', ''])('rejects currency %j', (currency) => {
    const result = createTenantSchema.safeParse({ ...tenant, currency });
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([['currency']]);
  });

  it('rejects unknown keys, on the tenant and on its owner', () => {
    expect(createTenantSchema.safeParse({ ...tenant, status: 'ACTIVE' }).success).toBe(false);
    expect(
      createTenantSchema.safeParse({ ...tenant, owner: { ...staff, role: 'SUPER_ADMIN' } }).success,
    ).toBe(false);
  });

  it('requires an owner', () => {
    expect(createTenantSchema.safeParse({ ...tenant, owner: undefined }).success).toBe(false);
  });
});

describe('updateTenantStatusSchema', () => {
  it('takes a known status and nothing else', () => {
    expect(updateTenantStatusSchema.parse({ status: 'SUSPENDED' })).toEqual({
      status: 'SUSPENDED',
    });
    expect(updateTenantStatusSchema.safeParse({ status: 'DELETED' }).success).toBe(false);
    expect(updateTenantStatusSchema.safeParse({ status: 'ACTIVE', slug: 'x' }).success).toBe(false);
  });
});

describe('idParamsSchema', () => {
  it.each([crypto.randomUUID(), '01938f6e-7c1a-7b3e-9d2f-4a5b6c7d8e9f'])('accepts %s', (id) => {
    expect(idParamsSchema.parse({ id })).toEqual({ id });
  });

  it('rejects anything that is not a UUID, and unknown keys', () => {
    expect(idParamsSchema.safeParse({ id: '1' }).success).toBe(false);
    expect(idParamsSchema.safeParse({ id: crypto.randomUUID(), tenantId: 'x' }).success).toBe(false);
  });
});
