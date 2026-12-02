import { randomUUID } from 'node:crypto';
import { BOOKING_STATUSES, INQUIRY_STATUSES, ROLES, TENANT_STATUSES } from '@booking/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { $Enums } from '../src/generated/prisma/client.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createPackage, createSlot, createTenant } from './factories.js';
import { testDatabaseUrl } from './test-env.js';

const prisma = createPrisma(testDatabaseUrl, 5);

async function seedTenant() {
  const tenant = await createTenant(prisma);
  const pkg = await createPackage(prisma, tenant.id);
  const slot = await createSlot(prisma, tenant.id, pkg.id, 2);
  return { tenant, pkg, slot };
}

let a: Awaited<ReturnType<typeof seedTenant>>;
let b: Awaited<ReturnType<typeof seedTenant>>;

beforeAll(async () => {
  a = await seedTenant();
  b = await seedTenant();
});

afterAll(async () => {
  await prisma.$disconnect();
});

function booking(tenantId: string, slotId: string) {
  return {
    tenantId,
    slotId,
    reference: randomUUID(),
    partySize: 1,
    totalCents: 5000,
    currency: 'USD',
    customerName: 'Test Customer',
    customerEmail: 'customer@example.com',
  };
}

function user(tenantId: string | null, role: $Enums.Role) {
  return { tenantId, role, email: `${randomUUID()}@example.com`, passwordHash: 'x', name: 'U' };
}

describe('database schema', () => {
  it('matches the shared enums', () => {
    expect(Object.values($Enums.Role)).toEqual([...ROLES]);
    expect(Object.values($Enums.BookingStatus)).toEqual([...BOOKING_STATUSES]);
    expect(Object.values($Enums.InquiryStatus)).toEqual([...INQUIRY_STATUSES]);
    expect(Object.values($Enums.TenantStatus)).toEqual([...TENANT_STATUSES]);
  });

  it('rejects booked above capacity', async () => {
    await expect(
      prisma.slot.update({ where: { id: a.slot.id }, data: { booked: 3 } }),
    ).rejects.toThrow(/Slot_booked_within_capacity/);
    await expect(
      prisma.slot.update({ where: { id: a.slot.id }, data: { booked: -1 } }),
    ).rejects.toThrow(/Slot_booked_within_capacity/);
    await expect(prisma.slot.findUniqueOrThrow({ where: { id: a.slot.id } })).resolves.toMatchObject(
      { booked: 0 },
    );
  });

  it("rejects a slot that points at another tenant's package", async () => {
    await expect(createSlot(prisma, a.tenant.id, b.pkg.id)).rejects.toThrow(/foreign key/i);
  });

  it("rejects a booking on another tenant's slot", async () => {
    await expect(prisma.booking.create({ data: booking(a.tenant.id, b.slot.id) })).rejects.toThrow(
      /foreign key/i,
    );
  });

  it("rejects an inquiry on another tenant's package", async () => {
    await expect(
      prisma.inquiry.create({
        data: {
          tenantId: a.tenant.id,
          packageId: b.pkg.id,
          name: 'N',
          email: 'n@example.com',
          message: 'Hi',
        },
      }),
    ).rejects.toThrow(/foreign key/i);
  });

  it('refuses to move a referenced slot or package to another tenant', async () => {
    const own = await seedTenant();
    await prisma.booking.create({ data: booking(own.tenant.id, own.slot.id) });
    await expect(
      prisma.slot.update({
        where: { id: own.slot.id },
        data: { tenantId: b.tenant.id, packageId: b.pkg.id },
      }),
    ).rejects.toThrow(/foreign key/i);
    await expect(
      prisma.package.update({ where: { id: own.pkg.id }, data: { tenantId: b.tenant.id } }),
    ).rejects.toThrow(/foreign key/i);
    await expect(
      prisma.booking.findFirstOrThrow({ where: { slotId: own.slot.id } }),
    ).resolves.toMatchObject({ tenantId: own.tenant.id });
  });

  it('refuses to move a package with inquiries to another tenant', async () => {
    const pkg = await createPackage(prisma, a.tenant.id);
    await prisma.inquiry.create({
      data: {
        tenantId: a.tenant.id,
        packageId: pkg.id,
        name: 'N',
        email: 'n@example.com',
        message: 'Hi',
      },
    });
    await expect(
      prisma.package.update({ where: { id: pkg.id }, data: { tenantId: b.tenant.id } }),
    ).rejects.toThrow(/foreign key/i);
  });

  it('rejects a staff user without a tenant and a super admin with one', async () => {
    await expect(prisma.user.create({ data: user(null, 'TENANT_STAFF') })).rejects.toThrow(
      /User_role_matches_tenant/,
    );
    await expect(prisma.user.create({ data: user(a.tenant.id, 'SUPER_ADMIN') })).rejects.toThrow(
      /User_role_matches_tenant/,
    );
    await expect(prisma.user.create({ data: user(null, 'SUPER_ADMIN') })).resolves.toBeDefined();
  });

  it('rejects a booking without customer details unless anonymized', async () => {
    const anonymous = { ...booking(a.tenant.id, a.slot.id), customerName: null };
    await expect(prisma.booking.create({ data: anonymous })).rejects.toThrow(
      /Booking_pii_present_unless_anonymized/,
    );
    await expect(
      prisma.booking.create({ data: { ...anonymous, anonymizedAt: new Date() } }),
    ).resolves.toBeDefined();
  });

  it('rejects an inquiry without contact details unless anonymized', async () => {
    const empty = { tenantId: a.tenant.id, name: 'N', email: 'n@example.com' };
    await expect(prisma.inquiry.create({ data: empty })).rejects.toThrow(
      /Inquiry_pii_present_unless_anonymized/,
    );
    await expect(
      prisma.inquiry.create({ data: { ...empty, anonymizedAt: new Date() } }),
    ).resolves.toBeDefined();
  });

  it('rejects an empty party and a negative price', async () => {
    await expect(
      prisma.booking.create({ data: { ...booking(a.tenant.id, a.slot.id), partySize: 0 } }),
    ).rejects.toThrow(/Booking_party_size_positive/);
    await expect(
      prisma.package.update({ where: { id: a.pkg.id }, data: { priceCents: -1 } }),
    ).rejects.toThrow(/Package_price_not_negative/);
  });

  it('allows the same package slug in two tenants but not twice in one', async () => {
    const slug = `shared-${randomUUID()}`;
    await createPackage(prisma, a.tenant.id, slug);
    await expect(createPackage(prisma, b.tenant.id, slug)).resolves.toBeDefined();
    await expect(createPackage(prisma, a.tenant.id, slug)).rejects.toThrow(/unique/i);
  });
});
