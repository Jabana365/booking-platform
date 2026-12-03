import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { Env } from '../../config/env.js';
import type { $Enums, PrismaClient } from '../../generated/prisma/client.js';
import { writeAudit } from '../audit/repository.js';
import {
  claim,
  deleteSettled,
  findDue,
  findUnsentSince,
  moveMail,
  releaseClaimed,
} from './repository.js';
import { createResendSender, type Send } from './sender.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// The wait before the second try, the third and so on. The try after the last wait is the last one.
const WAITS = [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 12 * HOUR];
const IN_HAND = 5 * MINUTE;
const TOO_OLD_TO_SEND = 2 * DAY;
const KEPT = 30 * DAY;
const PER_RUN = 10;
const EXPIRED_PER_RUN = 100;

type Settled = Parameters<typeof moveMail>[3] & { status: 'SENT' | 'FAILED' };

export function createEmailWorker({
  prisma,
  send,
  log,
  now = () => new Date(),
}: {
  prisma: PrismaClient;
  send: Send;
  log: Pick<FastifyBaseLogger, 'warn' | 'error'>;
  now?: () => Date;
}) {
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<unknown> = Promise.resolve();

  const ago = (ms: number) => new Date(now().getTime() - ms);

  // A mail's end is recorded with it, naming the row and never the address.
  async function settle(
    mail: { id: string; tenantId: string | null },
    from: $Enums.OutboxStatus,
    data: Settled,
  ): Promise<void> {
    await prisma.$transaction(async (tx) => {
      if (!(await moveMail(tx, mail.id, from, { ...data, updatedAt: now() }))) return;
      await writeAudit(tx, {
        tenantId: mail.tenantId,
        actorUserId: null,
        action: data.status === 'SENT' ? 'email.sent' : 'email.failed',
        entityType: 'EmailOutbox',
        entityId: mail.id,
      });
    });
  }

  async function tidy(): Promise<void> {
    await releaseClaimed(prisma, ago(IN_HAND), now());
    for (const mail of await findUnsentSince(prisma, ago(TOO_OLD_TO_SEND), EXPIRED_PER_RUN)) {
      await settle(mail, 'PENDING', { status: 'FAILED', lastError: 'expired' });
    }
    await deleteSettled(prisma, ago(KEPT));
  }

  async function takeNext() {
    for (;;) {
      const due = await findDue(prisma, now());
      // Lost to another worker: it is no longer due, and the next one is looked for.
      if (!due || (await claim(prisma, due.id, now()))) return due;
    }
  }

  async function deliver(mail: NonNullable<Awaited<ReturnType<typeof findDue>>>): Promise<void> {
    const result = await send(mail);
    const attempts = mail.attempts + 1;
    if (result.ok) {
      return settle(mail, 'SENDING', { status: 'SENT', attempts, sentAt: now(), lastError: null });
    }
    const { reason } = result;
    const wait = result.permanent ? undefined : WAITS[mail.attempts];
    if (wait === undefined) {
      log.warn({ outboxId: mail.id, reason }, 'email not sent, giving up');
      return settle(mail, 'SENDING', { status: 'FAILED', attempts, lastError: reason });
    }
    log.warn({ outboxId: mail.id, reason }, 'email not sent, will try again');
    await moveMail(prisma, mail.id, 'SENDING', {
      status: 'PENDING',
      attempts,
      nextAttemptAt: new Date(now().getTime() + wait),
      lastError: reason,
      updatedAt: now(),
    });
  }

  async function runOnce(): Promise<void> {
    await tidy();
    for (let sent = 0; sent < PER_RUN && !stopping; sent += 1) {
      const mail = await takeNext();
      if (!mail) return;
      await deliver(mail);
    }
  }

  return {
    runOnce,

    start(intervalMs = 5000): void {
      stopping = false;
      const tick = () => {
        running = runOnce()
          .catch((error: unknown) => log.error({ err: error }, 'email worker run failed'))
          .finally(() => {
            if (!stopping) timer = setTimeout(tick, intervalMs);
          });
      };
      tick();
    },

    // Lets the mail in hand finish and starts no other.
    async stop(): Promise<void> {
      stopping = true;
      clearTimeout(timer);
      await running;
    },
  };
}

export function startEmail({
  app,
  env,
  prisma,
  fetch = globalThis.fetch,
}: {
  app: FastifyInstance;
  env: Env;
  prisma: PrismaClient;
  fetch?: typeof globalThis.fetch;
}): void {
  const { RESEND_API_KEY: apiKey, EMAIL_FROM: from } = env;
  if (apiKey === undefined || from === undefined) {
    app.log.warn('email is not configured; messages wait in the outbox');
    return;
  }
  const send = createResendSender({ apiKey, from, fetch });
  const worker = createEmailWorker({ prisma, send, log: app.log });
  // Stopped as the app closes, which is before the database does.
  app.addHook('onClose', () => worker.stop());
  worker.start();
}
