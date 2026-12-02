import { randomInt, randomUUID } from 'node:crypto';
import type { $Enums, Prisma, PrismaClient } from '../src/generated/prisma/client.js';

// Every row gets random unique values, so suites never need to truncate tables.
export function createTenant(prisma: PrismaClient) {
  const slug = `t-${randomUUID()}`;
  return prisma.tenant.create({
    data: { slug, name: slug, contactEmail: 'owner@example.com' },
  });
}

export function createUser(
  prisma: PrismaClient,
  {
    tenantId,
    role,
    passwordHash = 'x',
    email = `u-${randomUUID()}@example.com`,
  }: { tenantId: string | null; role: $Enums.Role; passwordHash?: string; email?: string },
) {
  return prisma.user.create({ data: { tenantId, role, passwordHash, email, name: 'U' } });
}

export function createPackage(
  prisma: PrismaClient,
  tenantId: string,
  slug = `p-${randomUUID()}`.slice(0, 48),
  isPublished = false,
) {
  return prisma.package.create({
    data: {
      tenantId,
      slug,
      title: 'Desert tour',
      description: 'Half day',
      priceCents: 5000,
      isPublished,
    },
  });
}

export function createSlot(prisma: PrismaClient, tenantId: string, packageId: string, capacity = 5) {
  const startsAt = new Date(Date.UTC(2030, 0, 1) + randomInt(0, 100_000_000) * 1000);
  return prisma.slot.create({ data: { tenantId, packageId, startsAt, capacity } });
}

// Writes the row only: a test that relies on the slot's count sets it itself.
export function createBooking(
  prisma: Prisma.TransactionClient,
  tenantId: string,
  slotId: string,
  overrides: Partial<
    Pick<Prisma.BookingUncheckedCreateInput, 'status' | 'partySize' | 'createdAt'>
  > = {},
) {
  return prisma.booking.create({
    data: {
      tenantId,
      slotId,
      reference: randomUUID(),
      partySize: 1,
      totalCents: 5000,
      currency: 'USD',
      customerName: 'Test Customer',
      customerEmail: 'customer@example.com',
      ...overrides,
    },
  });
}
