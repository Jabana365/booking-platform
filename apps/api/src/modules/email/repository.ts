import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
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

  // Fields are picked one by one, so that nothing handed in can set the tenant or the status.
  add({ toEmail, replyTo, subject, html, text }: Mail) {
    return this.db.emailOutbox.create({
      data: { tenantId: this.scope.tenantId, toEmail, replyTo, subject, html, text },
    });
  }
}
