import type {
  createInquirySchema,
  InquiryDto,
  InquiryStatus,
  listInquiriesQuerySchema,
} from '@booking/shared';
import type { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { TenantContext, TenantScope } from '../../plugins/auth.js';
import { writeAudit } from '../audit/repository.js';
import { PackageRepository } from '../packages/repository.js';
import { packageNotFound } from '../packages/service.js';
import { InquiryRepository, type InquiryRecord } from './repository.js';

const failure = (statusCode: number, message: string) =>
  Object.assign(new Error(message), { statusCode });
const inquiryNotFound = () => failure(404, 'Inquiry not found');

function toInquiryDto({ package: about, ...inquiry }: InquiryRecord): InquiryDto {
  return {
    id: inquiry.id,
    status: inquiry.status,
    packageId: inquiry.packageId,
    packageTitle: about?.title ?? null,
    name: inquiry.name,
    email: inquiry.email,
    phone: inquiry.phone,
    message: inquiry.message,
    createdAt: inquiry.createdAt.toISOString(),
  };
}

// What a visitor does: no user is behind it.
export async function createInquiry(
  prisma: PrismaClient,
  scope: TenantScope,
  { packageSlug, ...question }: z.infer<typeof createInquirySchema>,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    let packageId: string | null = null;
    if (packageSlug !== undefined) {
      const about = await new PackageRepository(tx, scope).findPublished(packageSlug);
      if (!about) throw packageNotFound();
      packageId = about.id;
    }
    const inquiry = await new InquiryRepository(tx, scope).create({ ...question, packageId });
    await writeAudit(tx, {
      tenantId: scope.tenantId,
      actorUserId: null,
      action: 'inquiry.created',
      entityType: 'Inquiry',
      entityId: inquiry.id,
    });
  });
}

export function createInquiryService(prisma: PrismaClient, context: TenantContext) {
  const repository = new InquiryRepository(prisma, context);

  return {
    async list({ status, cursor, limit }: z.infer<typeof listInquiriesQuerySchema>) {
      // Looked up within the tenant, so that another tenant's id says nothing about its rows.
      const after = cursor === undefined ? undefined : await repository.findPosition(cursor);
      if (after === null) throw failure(400, 'Unknown cursor');
      const rows = await repository.list({ status, after, take: limit + 1 });
      const inquiries = rows.slice(0, limit).map(toInquiryDto);
      return { inquiries, nextCursor: rows.length > limit ? (inquiries.at(-1)?.id ?? null) : null };
    },

    async get(id: string): Promise<InquiryDto> {
      const found = await repository.find(id);
      if (!found) throw inquiryNotFound();
      return toInquiryDto(found);
    },

    async setStatus(id: string, to: InquiryStatus): Promise<InquiryDto> {
      return prisma.$transaction(async (tx) => {
        const inquiries = new InquiryRepository(tx, context);
        const inquiry = await inquiries.find(id);
        if (!inquiry) throw inquiryNotFound();
        const from = inquiry.status;
        if (from === to) return toInquiryDto(inquiry);
        // Somebody else got there first: say so instead of overwriting or dropping a change.
        if (!(await inquiries.moveStatus(id, from, to))) {
          throw failure(409, 'The inquiry was just changed, please try again');
        }
        await writeAudit(tx, {
          tenantId: context.tenantId,
          actorUserId: context.userId,
          action: 'inquiry.status_changed',
          entityType: 'Inquiry',
          entityId: id,
          metadata: { from, to },
        });
        return toInquiryDto({ ...inquiry, status: to });
      });
    },
  };
}
