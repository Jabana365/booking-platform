import { randomUUID } from 'node:crypto';
import { BOOKING_STATUSES, INQUIRY_STATUSES, ROLES, TENANT_STATUSES } from '@booking/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { $Enums } from '../src/generated/prisma/client.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createPackage, createSlot, createTenant, createUser } from './factories.js';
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

function tenantWithSlug(slug: string) {
  return prisma.tenant.create({ data: { slug, name: 'T', contactEmail: 'owner@example.com' } });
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

  it('rejects a package slug that would not survive in an address', async () => {
    await expect(createPackage(prisma, a.tenant.id, 'Bad Slug')).rejects.toThrow(
      /Package_slug_format/,
    );
  });

  it('rejects a negative booking total', async () => {
    await expect(
      prisma.booking.create({ data: { ...booking(a.tenant.id, a.slot.id), totalCents: -1 } }),
    ).rejects.toThrow(/Booking_total_not_negative/);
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
    await expect(createUser(prisma, { tenantId: null, role: 'TENANT_STAFF' })).rejects.toThrow(
      /User_role_matches_tenant/,
    );
    await expect(
      createUser(prisma, { tenantId: a.tenant.id, role: 'SUPER_ADMIN' }),
    ).rejects.toThrow(/User_role_matches_tenant/);
    await expect(
      createUser(prisma, { tenantId: null, role: 'SUPER_ADMIN' }),
    ).resolves.toBeDefined();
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

  it('stores emails in lowercase only', async () => {
    const staff = (email: string) =>
      createUser(prisma, { tenantId: a.tenant.id, role: 'TENANT_STAFF', email });
    // The test database outlives a run, so fixed values have to be freed first.
    await prisma.user.deleteMany({ where: { email: 'a@example.com' } });

    await expect(staff('A@example.com')).rejects.toThrow(/User_email_lowercase/);
    await expect(staff('a@example.com')).resolves.toMatchObject({ email: 'a@example.com' });
  });

  it.each(['Desert', 'a--b', '-a', 'a b'])('rejects the tenant slug %j', async (slug) => {
    await expect(tenantWithSlug(slug)).rejects.toThrow(/Tenant_slug_format/);
  });

  it('accepts a hyphenated lowercase tenant slug', async () => {
    await prisma.tenant.deleteMany({ where: { slug: 'desert-tours-2' } });
    await expect(tenantWithSlug('desert-tours-2')).resolves.toMatchObject({
      slug: 'desert-tours-2',
    });
  });

  it('allows the same package slug in two tenants but not twice in one', async () => {
    const slug = `shared-${randomUUID()}`;
    await createPackage(prisma, a.tenant.id, slug);
    await expect(createPackage(prisma, b.tenant.id, slug)).resolves.toBeDefined();
    await expect(createPackage(prisma, a.tenant.id, slug)).rejects.toThrow(/unique/i);
  });

  describe('tour photos', () => {
    const photo = (tenantId: string, packageId: string, key: string, contentType = 'image/jpeg') =>
      prisma.tourPhoto.create({
        data: { tenantId, packageId, key, contentType, bytes: 10, description: 'A dune', position: 0 },
      });
    const keyFor = (tenantId: string, packageId: string) =>
      `tenants/${tenantId}/tours/${packageId}/${randomUUID()}.jpg`;

    it('keeps a photo whose key sits under its own business and tour', async () => {
      await expect(
        photo(a.tenant.id, a.pkg.id, keyFor(a.tenant.id, a.pkg.id)),
      ).resolves.toMatchObject({ confirmedAt: null });
    });

    it('refuses a key under another business or tour', async () => {
      await expect(photo(a.tenant.id, a.pkg.id, keyFor(b.tenant.id, a.pkg.id))).rejects.toThrow(
        /TourPhoto_key_within_tour/,
      );
      await expect(photo(a.tenant.id, a.pkg.id, keyFor(a.tenant.id, b.pkg.id))).rejects.toThrow(
        /TourPhoto_key_within_tour/,
      );
    });

    it('refuses a photo for another business tour', async () => {
      await expect(photo(a.tenant.id, b.pkg.id, keyFor(a.tenant.id, b.pkg.id))).rejects.toThrow(
        /foreign key/i,
      );
    });

    it('refuses a photo of another type', async () => {
      await expect(
        photo(a.tenant.id, a.pkg.id, keyFor(a.tenant.id, a.pkg.id), 'image/gif'),
      ).rejects.toThrow(/TourPhoto_content_type/);
    });
  });
});
