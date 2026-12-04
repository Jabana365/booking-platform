import type { Prisma } from '../../generated/prisma/client.js';

// Takes a transaction so that the record commits or rolls back with the change it describes.
export async function writeAudit(
  tx: Prisma.TransactionClient,
  entry: {
    tenantId: string | null;
    actorUserId: string | null;
    action: string;
    entityType: string;
    entityId: string;
    metadata?: Prisma.InputJsonObject;
  },
): Promise<void> {
  await tx.auditLog.create({ data: entry });
}
