import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { publicScope } from '../../plugins/auth.js';
import type { Payments } from '../../plugins/stripe.js';
import { settle } from './checkout.js';
import { findHoldsPast } from './repository.js';

const everyMs = 60_000;
// Stripe's own event for a session that ran out is given this long to arrive first.
const GRACE_MS = 2 * 60_000;

// Runs for every business, like the mail worker. Each hold past its time is closed at Stripe and
// then settled as Stripe says: paid, or released. One that fails waits for the next round.
export async function sweepHolds(deps: {
  prisma: PrismaClient;
  payments: Payments;
  now: Date;
  origin: string;
  log: FastifyBaseLogger;
}): Promise<number> {
  const due = await findHoldsPast(deps.prisma, new Date(deps.now.getTime() - GRACE_MS), 100);
  let settled = 0;
  for (const payment of due) {
    try {
      await settle(deps, publicScope(payment.tenantId), payment, { expire: true });
      settled += 1;
    } catch (error) {
      deps.log.warn({ err: error, payment: payment.id }, 'hold not settled');
    }
  }
  return settled;
}

export function startHoldSweep({
  app,
  prisma,
  payments,
  origin,
}: {
  app: FastifyInstance;
  prisma: PrismaClient;
  payments: Payments | null;
  origin: string;
}): void {
  if (payments === null) return;
  const timer = setInterval(() => {
    sweepHolds({ prisma, payments, now: new Date(), origin, log: app.log }).catch((error: unknown) =>
      app.log.warn({ err: error }, 'hold sweep failed'),
    );
  }, everyMs);
  timer.unref();
  app.addHook('onClose', () => clearInterval(timer));
}
