import type { $Enums, Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { TenantScope } from '../../plugins/auth.js';
import type { Mail } from './templates.js';

export class OutboxRepository {
  constructor(
    private readonly db: PrismaClient | Prisma.TransactionClient,
    private readonly scope: TenantScope,
  ) {}

  // What a mail says about the business it is written for.
  business() {
    return this.db.tenant.findUniqueOrThrow({
      where: { id: this.scope.tenantId },
      select: { name: true, contactEmail: true, timezone: true },
    });
  }

  // True for the one caller who may now tell the business that questions are waiting, which is
  // whoever first finds that it was not told since then.
  async claimQuestionNotice(since: Date) {
    const { count } = await this.db.tenant.updateMany({
      where: {
        id: this.scope.tenantId,
        OR: [{ questionNoticeAt: null }, { questionNoticeAt: { lte: since } }],
      },
      data: { questionNoticeAt: new Date() },
    });
    return count === 1;
  }

  // Fields are picked one by one, so that nothing handed in can set the tenant or the status.
  add({ toEmail, replyTo, subject, html, text }: Mail) {
    return this.db.emailOutbox.create({
      data: { tenantId: this.scope.tenantId, toEmail, replyTo, subject, html, text },
    });
  }
}

// The queries below act on every business's mail. Only the worker uses them: nothing that serves a
// request may.

// A mail claimed and never settled was in hand when the process stopped.
export function releaseClaimed(db: PrismaClient, claimedBefore: Date, now: Date) {
  return db.emailOutbox.updateMany({
    where: { status: 'SENDING', updatedAt: { lt: claimedBefore } },
    data: { status: 'PENDING', updatedAt: now },
  });
}

export function findUnsentSince(db: PrismaClient, madeBefore: Date, take: number) {
  return db.emailOutbox.findMany({
    where: { status: 'PENDING', createdAt: { lt: madeBefore } },
    select: { id: true, tenantId: true },
    take,
  });
}

export function deleteSettled(db: PrismaClient, madeBefore: Date) {
  return db.emailOutbox.deleteMany({
    where: { status: { in: ['SENT', 'FAILED'] }, createdAt: { lt: madeBefore } },
  });
}

export function findDue(db: PrismaClient, now: Date) {
  return db.emailOutbox.findFirst({
    where: { status: 'PENDING', nextAttemptAt: { lte: now } },
    orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
  });
}

// True only for the caller whose write took the mail, still due, into its own hands.
export async function claim(db: PrismaClient, id: string, now: Date) {
  const { count } = await db.emailOutbox.updateMany({
    where: { id, status: 'PENDING', nextAttemptAt: { lte: now } },
    data: { status: 'SENDING', updatedAt: now },
  });
  return count === 1;
}

// True only when the mail was still as the caller left it.
export async function moveMail(
  db: Prisma.TransactionClient,
  id: string,
  from: $Enums.OutboxStatus,
  data: Pick<
    Prisma.EmailOutboxUncheckedUpdateInput,
    'status' | 'attempts' | 'nextAttemptAt' | 'lastError' | 'sentAt' | 'updatedAt'
  >,
) {
  const { count } = await db.emailOutbox.updateMany({ where: { id, status: from }, data });
  return count === 1;
}
