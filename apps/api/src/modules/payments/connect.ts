import type { StripeConnectionDto } from '@booking/shared';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { TenantContext, TenantScope } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import type { Payments } from '../../plugins/stripe.js';
import { writeAudit } from '../audit/repository.js';
import { ConnectionRepository } from './repository.js';

// Stores whether the business can take charges, audited only when it changed. True if it changed:
// the caller then clears the storefront, once the transaction has committed. Who changed it is
// null when Stripe said so.
export async function storeCharges(
  tx: Prisma.TransactionClient,
  scope: TenantScope,
  chargesEnabled: boolean,
  actorUserId: string | null,
): Promise<boolean> {
  if (!(await new ConnectionRepository(tx, scope).setCharges(chargesEnabled))) return false;
  await writeAudit(tx, {
    tenantId: scope.tenantId,
    actorUserId,
    action: 'stripe.charges_changed',
    entityType: 'Tenant',
    entityId: scope.tenantId,
    metadata: { chargesEnabled },
  });
  return true;
}

export function createConnectService(
  prisma: PrismaClient,
  cache: Cache,
  payments: Payments,
  context: TenantContext,
  origin: string,
) {
  const connection = new ConnectionRepository(prisma, context);
  const shown = (found: {
    stripeAccountId: string | null;
    chargesEnabled: boolean;
  }): StripeConnectionDto => ({
    connected: found.stripeAccountId !== null,
    chargesEnabled: found.chargesEnabled,
  });

  return {
    async show(): Promise<StripeConnectionDto> {
      return shown(await connection.find());
    },

    // Makes the business's account once, then sends the owner to Stripe to finish it.
    async connect(): Promise<{ url: string }> {
      const found = await connection.find();
      let { stripeAccountId } = found;
      if (stripeAccountId === null) {
        // The same key for every try, so Stripe makes one account however often this runs.
        const { id } = await payments.createAccount(`account-${context.tenantId}`, found.contactEmail);
        await prisma.$transaction(async (tx) => {
          if (!(await new ConnectionRepository(tx, context).setAccount(id))) return;
          await writeAudit(tx, {
            tenantId: context.tenantId,
            actorUserId: context.userId,
            action: 'stripe.connected',
            entityType: 'Tenant',
            entityId: context.tenantId,
          });
        });
        ({ stripeAccountId } = await connection.find());
      }
      const back = `${origin}/dashboard/settings?stripe=return`;
      return { url: await payments.onboardingLink(stripeAccountId ?? '', back, back) };
    },

    // Asks Stripe, not the last event, whether the account can take charges now.
    async refresh(): Promise<StripeConnectionDto> {
      const found = await connection.find();
      if (found.stripeAccountId === null) return shown(found);
      const chargesEnabled = await payments.canCharge(found.stripeAccountId);
      const changed = await prisma.$transaction((tx) =>
        storeCharges(tx, context, chargesEnabled, context.userId),
      );
      if (changed) await cache.forget(`business:${found.slug}`);
      return shown({ ...found, chargesEnabled });
    },
  };
}
