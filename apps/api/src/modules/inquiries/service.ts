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
import { sentOtherwise } from '../bookings/service.js';
import { OutboxRepository } from '../email/repository.js';
import { inquiryForBusiness, questionsWaiting } from '../email/templates.js';
import { PackageRepository } from '../packages/repository.js';
import { packageNotFound } from '../packages/service.js';
import { LostRace, retryOnLostRace } from '../slots/race.js';
import { dayRange } from '../slots/zone.js';
import { StaffRepository } from '../staff/repository.js';
import { isDuplicate } from '../tenants/repository.js';
import { InquiryRepository, type InquiryRecord } from './repository.js';

// Anybody can ask, as often as the limits on requests let them, and every business's mail leaves
// through one account. Past this many in an hour a question only waits on the dashboard, and the
// business is told once an hour that some do.
const MAILED_PER_HOUR = 20;
const HOUR = 60 * 60_000;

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

// What a visitor does: no user is behind it. With a key, the same question sent again is kept once.
export async function createInquiry(
  prisma: PrismaClient,
  scope: TenantScope,
  origin: string,
  { packageSlug, ...question }: z.infer<typeof createInquirySchema>,
  key?: string,
): Promise<void> {
  const attempt = () =>
    prisma.$transaction(async (tx) => {
      const inquiries = new InquiryRepository(tx, scope);
      // Looked up first: the tour asked about may have been taken down since the first send.
      const first = key === undefined ? null : await inquiries.findByKey(key);
      if (first) {
        const same =
          first.package?.slug === packageSlug &&
          first.name === question.name &&
          first.email === question.email &&
          first.phone === (question.phone ?? null) &&
          first.message === question.message;
        if (!same) throw sentOtherwise();
        return;
      }
      let about = null;
      if (packageSlug !== undefined) {
        about = await new PackageRepository(tx, scope).findPublished(packageSlug);
        if (!about) throw packageNotFound();
      }
      const packageId = about?.id ?? null;
      const inquiry = await inquiries.create({ ...question, packageId, idempotencyKey: key });
      await writeAudit(tx, {
        tenantId: scope.tenantId,
        actorUserId: null,
        action: 'inquiry.created',
        entityType: 'Inquiry',
        entityId: inquiry.id,
      });
      // This question is among those counted.
      const anHourAgo = new Date(Date.now() - HOUR);
      const asked = await inquiries.countSince(anHourAgo, MAILED_PER_HOUR + 1);
      const outbox = new OutboxRepository(tx, scope);
      if (asked > MAILED_PER_HOUR) {
        if (await outbox.claimQuestionNotice(anHourAgo)) {
          const link = `${origin}/dashboard/inquiries`;
          await outbox.add(questionsWaiting(await outbox.business(), link));
        }
        return;
      }
      await outbox.add(
        inquiryForBusiness(await outbox.business(), {
          name: question.name,
          email: question.email,
          phone: question.phone ?? null,
          message: question.message,
          packageTitle: about?.title ?? null,
        }),
      );
    });

  await retryOnLostRace(() =>
    attempt().catch((error: unknown) => {
      // The key is taken: the first send has been written meanwhile and the next attempt finds it.
      throw isDuplicate(error) ? new LostRace() : error;
    }),
  );
}

export function createInquiryService(prisma: PrismaClient, context: TenantContext) {
  const repository = new InquiryRepository(prisma, context);

  return {
    async list({ status, from, to, packageId, cursor, limit }: z.infer<typeof listInquiriesQuerySchema>) {
      // Looked up within the tenant, so that another tenant's id says nothing about its rows.
      const after = cursor === undefined ? undefined : await repository.findPosition(cursor);
      if (after === null) throw failure(400, 'Unknown cursor');
      // Days are the business's own, so its time zone is read only when a day is asked for.
      const asked =
        from === undefined && to === undefined
          ? undefined
          : dayRange({ from, to }, (await new StaffRepository(prisma, context).findTenant()).timezone);
      const rows = await repository.list({ status, asked, packageId, after, take: limit + 1 });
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
