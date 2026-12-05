import type { FastifyBaseLogger } from 'fastify';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { publicScope } from '../../plugins/auth.js';
import type { Cache } from '../../plugins/cache.js';
import type { StripeEventInput } from '../../plugins/stripe.js';
import { storeCharges } from './connect.js';
import { findBusinessByAccount } from './repository.js';

export interface EventDeps {
  prisma: PrismaClient;
  cache: Cache;
  log: FastifyBaseLogger;
}

// What an event changed that is kept outside the database: cache groups to clear once committed.
type Effect = (tx: Prisma.TransactionClient) => Promise<string[]>;

// Stripe sends an event again until it is answered 200, and may send one twice anyway. An event is
// recorded by id in the transaction that acts on it: one already recorded is not acted on again,
// and one whose effect failed is not recorded, so that Stripe's next try acts on it.
export async function handleEvent(deps: EventDeps, event: StripeEventInput): Promise<void> {
  const effect = effectOf(deps, event);
  const forget = await deps.prisma.$transaction(async (tx) => {
    const { count } = await tx.stripeEvent.createMany({
      data: [{ id: event.id, type: event.type, account: event.account }],
      skipDuplicates: true,
    });
    return count === 0 ? [] : effect(tx);
  });
  for (const group of forget) await deps.cache.forget(group);
}

function effectOf(deps: EventDeps, event: StripeEventInput): Effect {
  switch (event.type) {
    case 'account.updated':
      return (tx) => accountUpdated(deps, tx, event);
    default:
      return async () => [];
  }
}

async function accountUpdated(
  { log }: EventDeps,
  tx: Prisma.TransactionClient,
  event: StripeEventInput,
): Promise<string[]> {
  const business = event.account === null ? null : await findBusinessByAccount(tx, event.account);
  if (!business) {
    log.warn({ event: event.id, account: event.account }, 'Stripe event for an unknown account');
    return [];
  }
  const chargesEnabled = event.object.charges_enabled === true;
  const changed = await storeCharges(tx, publicScope(business.id), chargesEnabled, null);
  return changed ? [`business:${business.slug}`] : [];
}
