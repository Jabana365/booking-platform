import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Prisma } from '../src/generated/prisma/client.js';
import { createResendSender } from '../src/modules/email/sender.js';
import { createEmailWorker, startEmail } from '../src/modules/email/worker.js';
import { createPrisma } from '../src/plugins/prisma.js';
import { createTenant } from './factories.js';
import { startApp, testEnv } from './helpers.js';
import { workerDatabaseUrl } from './test-env.js';

const prisma = createPrisma(workerDatabaseUrl, 5);
afterAll(() => prisma.$disconnect());
beforeEach(() => prisma.emailOutbox.deleteMany());

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const apiKey = `re_${randomUUID()}`;
const from = 'Bookings <bookings@example.com>';
const secrets = ['amal@example.com', 'desk@example.com', 'Dear Amal', apiKey];

const answer = (status: number, body: object = {}) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

function setup(
  fetch = vi.fn<typeof globalThis.fetch>(() => answer(200, { id: 'x' })),
  pause: (ms: number) => Promise<void> = () => Promise.resolve(),
) {
  let at = Date.now() + 1000;
  const log = { warn: vi.fn(), error: vi.fn() };
  const send = createResendSender({ apiKey, from, fetch });
  const make = () => createEmailWorker({ prisma, send, log, pause, now: () => new Date(at) });
  return {
    fetch,
    log,
    make,
    worker: make(),
    now: () => at,
    pass: (ms: number) => (at += ms),
  };
}

async function queued(data: Partial<Prisma.EmailOutboxUncheckedCreateInput> = {}) {
  const tenant = await createTenant(prisma);
  return prisma.emailOutbox.create({
    data: {
      tenantId: tenant.id,
      toEmail: 'amal@example.com',
      replyTo: 'desk@example.com',
      subject: 'We received your booking request BK-1',
      html: '<p>Dear Amal</p>',
      text: 'Dear Amal',
      ...data,
    },
  });
}

const row = (id: string) => prisma.emailOutbox.findUniqueOrThrow({ where: { id } });
const audits = (entityId: string) => prisma.auditLog.findMany({ where: { entityId } });
const keyOf = (call: Parameters<typeof globalThis.fetch>) =>
  (call[1]?.headers as Record<string, string>)['Idempotency-Key'];

describe('sending', () => {
  it('asks Resend with the mail as it was written, under a key of its own', async () => {
    const { worker, fetch } = setup();
    const mail = await queued();

    await worker.runOnce();

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': `outbox/${mail.id}`,
    });
    expect(JSON.parse(init?.body as string)).toEqual({
      from,
      to: ['amal@example.com'],
      reply_to: 'desk@example.com',
      subject: 'We received your booking request BK-1',
      html: '<p>Dear Amal</p>',
      text: 'Dear Amal',
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('records what was sent, naming no address', async () => {
    const { worker, now } = setup();
    const mail = await queued();

    await worker.runOnce();

    expect(await row(mail.id)).toMatchObject({ status: 'SENT', sentAt: new Date(now()) });
    const written = await audits(mail.id);
    expect(written).toMatchObject([
      {
        action: 'email.sent',
        entityType: 'EmailOutbox',
        actorUserId: null,
        tenantId: mail.tenantId,
      },
    ]);
    expect(JSON.stringify(written)).not.toContain('@');
  });

  it.each([
    [422, 'validation_error'],
    [400, 'validation_error'],
    [409, 'invalid_idempotent_request'],
  ])('gives up at once on %i %s', async (status, name) => {
    const { worker } = setup(vi.fn(() => answer(status, { name, message: 'no' })));
    const mail = await queued();

    await worker.runOnce();

    expect(await row(mail.id)).toMatchObject({ status: 'FAILED', lastError: `${status} ${name}` });
    expect(await audits(mail.id)).toMatchObject([{ action: 'email.failed' }]);
  });

  it.each([
    ['500', () => answer(500, { name: 'application_error' }), '500 application_error'],
    ['401', () => answer(401, { name: 'missing_api_key' }), '401 missing_api_key'],
    ['403', () => answer(403, { name: 'validation_error' }), '403 validation_error'],
    [
      'the same key in progress',
      () => answer(409, { name: 'concurrent_idempotent_requests' }),
      '409 concurrent_idempotent_requests',
    ],
    ['no network', () => Promise.reject(new TypeError('fetch failed')), 'network error'],
    [
      'no answer in time',
      () => Promise.reject(new DOMException('aborted', 'TimeoutError')),
      'timeout',
    ],
  ])('tries again after %s, later each time, and gives up on the sixth', async (_n, fails, reason) => {
    const { worker, fetch, pass } = setup(vi.fn(fails));
    const mail = await queued();
    await worker.runOnce();

    for (const [tries, wait] of [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 12 * HOUR].entries()) {
      expect(await row(mail.id)).toMatchObject({
        status: 'PENDING',
        attempts: tries + 1,
        lastError: reason,
      });
      pass(wait - 1);
      await worker.runOnce();
      expect(fetch).toHaveBeenCalledTimes(tries + 1);
      pass(1);
      await worker.runOnce();
      expect(fetch).toHaveBeenCalledTimes(tries + 2);
    }

    expect(await row(mail.id)).toMatchObject({ status: 'FAILED', attempts: 6, lastError: reason });
    expect(await audits(mail.id)).toMatchObject([{ action: 'email.failed' }]);
  });

  it('gives up waiting for Resend after five seconds', async () => {
    const silent = vi.fn<typeof globalThis.fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
        }),
    );
    const { worker } = setup(silent);
    const mail = await queued();
    const started = Date.now();

    await worker.runOnce();

    expect(Date.now() - started).toBeGreaterThanOrEqual(4900);
    expect(await row(mail.id)).toMatchObject({ status: 'PENDING', lastError: 'timeout' });
  }, 15_000);

  // Resend's messages quote what was sent to it, and a failure may carry anything.
  it.each([
    ['a refusal', () => answer(422, { name: 'validation_error', message: secrets.join(' ') })],
    ['a name that is not one', () => answer(500, { name: secrets.join(' ') })],
    ['a thrown error', () => Promise.reject(new Error(secrets.join(' ')))],
  ])('keeps addresses, bodies and the key out of the log and the row after %s', async (_n, fails) => {
    const { worker, log } = setup(vi.fn(fails));
    const mail = await queued();

    await worker.runOnce();

    const said = JSON.stringify([log.warn.mock.calls, log.error.mock.calls]);
    const { lastError } = await row(mail.id);
    expect(log.warn).toHaveBeenCalled();
    for (const secret of secrets) {
      expect(said).not.toContain(secret);
      expect(lastError).not.toContain(secret);
    }
  });
});

const busy =
  (name = 'rate_limit_exceeded', retryAfter?: string) =>
  () =>
    Promise.resolve(
      new Response(JSON.stringify({ name }), {
        status: 429,
        headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter },
      }),
    );

describe('when Resend says it is busy', () => {
  it('holds the mail as long as asked, counts no try, and asks for nothing meanwhile', async () => {
    const { worker, fetch, pass, now } = setup(vi.fn(busy('rate_limit_exceeded', '7')));
    const first = await queued();
    await queued();
    await queued();

    await worker.runOnce();

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await row(first.id)).toMatchObject({
      status: 'PENDING',
      attempts: 0,
      lastError: '429 rate_limit_exceeded',
      nextAttemptAt: new Date(now() + 7000),
    });
    pass(6999);
    await worker.runOnce();
    expect(fetch).toHaveBeenCalledTimes(1);
    pass(1);
    await worker.runOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a quota used up for the day', busy('daily_quota_exceeded'), HOUR],
    ['a quota used up for the month', busy('monthly_quota_exceeded'), HOUR],
    ['no time given', busy(), MINUTE],
    ['a date for a time', busy('rate_limit_exceeded', 'Fri, 04 Dec 2026 12:00:00 GMT'), MINUTE],
    ['no wait at all', busy('rate_limit_exceeded', '0'), 1000],
    ['a wait of days', busy('rate_limit_exceeded', '999999'), HOUR],
  ])('holds a mail after %s', async (_n, answers, wait) => {
    const { worker, now } = setup(vi.fn(answers));
    const mail = await queued();

    await worker.runOnce();

    const held = { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(now() + wait) };
    expect(await row(mail.id)).toMatchObject(held);
  });

  it('gives a mail up only when it is two days old', async () => {
    const { worker, pass, now } = setup(vi.fn(busy('daily_quota_exceeded')));
    const mail = await queued({ createdAt: new Date(now() - 47 * HOUR) });

    await worker.runOnce();
    expect(await row(mail.id)).toMatchObject({ status: 'PENDING', attempts: 0 });
    pass(2 * HOUR);
    await worker.runOnce();

    expect(await row(mail.id)).toMatchObject({ status: 'FAILED', lastError: 'expired' });
  });
});

describe('the pace', () => {
  it('leaves half a second between sends, and none before the first or after the last', async () => {
    const did: string[] = [];
    const { worker } = setup(
      vi.fn(() => {
        did.push('send');
        return answer(200);
      }),
      (ms) => {
        did.push(`pause ${ms}`);
        return Promise.resolve();
      },
    );
    for (let n = 0; n < 3; n += 1) await queued();

    await worker.runOnce();

    expect(did).toEqual(['send', 'pause 500', 'send', 'pause 500', 'send']);
  });

  it('is not waited out by a worker that is stopped', async () => {
    const pause = vi.fn(() => new Promise<void>(() => {}));
    const fetch = vi.fn<typeof globalThis.fetch>(() => answer(200));
    const send = createResendSender({ apiKey, from, fetch });
    const log = { warn: vi.fn(), error: vi.fn() };
    const worker = createEmailWorker({ prisma, send, log, pause });
    onTestFinished(() => worker.stop());
    await queued({ nextAttemptAt: new Date(Date.now() - 2 * MINUTE) });
    const next = await queued({ nextAttemptAt: new Date(Date.now() - MINUTE) });
    worker.start(20);
    await vi.waitFor(() => expect(pause).toHaveBeenCalled());

    await worker.stop();

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await row(next.id)).toMatchObject({ status: 'PENDING' });
  });
});

describe('the outbox', () => {
  it('is worked ten at a time, oldest due first', async () => {
    const { worker, fetch } = setup();
    const rows = [];
    for (let n = 0; n < 12; n += 1) {
      rows.push(await queued({ nextAttemptAt: new Date(Date.now() - (12 - n) * MINUTE) }));
    }

    await worker.runOnce();

    expect(fetch.mock.calls.map(keyOf)).toEqual(rows.slice(0, 10).map((r) => `outbox/${r.id}`));
  });

  it('leaves a mail that is not due yet', async () => {
    const { worker, fetch } = setup();
    await queued({ nextAttemptAt: new Date(Date.now() + HOUR) });

    await worker.runOnce();

    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends each mail once when two work on it', async () => {
    const { make, fetch } = setup();
    const rows = [];
    for (let n = 0; n < 15; n += 1) rows.push(await queued());

    await Promise.all([make().runOnce(), make().runOnce()]);
    await make().runOnce();

    const keys = fetch.mock.calls.map(keyOf);
    expect(keys).toHaveLength(15);
    expect(new Set(keys).size).toBe(15);
  });

  // As when the process stopped between claiming a mail and hearing back.
  it('sends again, under the same key, a mail left half sent', async () => {
    const { worker, fetch, now } = setup();
    const left = await queued({ status: 'SENDING', updatedAt: new Date(now() - 6 * MINUTE) });
    const inHand = await queued({ status: 'SENDING', updatedAt: new Date(now() - 4 * MINUTE) });

    await worker.runOnce();

    expect(fetch.mock.calls.map(keyOf)).toEqual([`outbox/${left.id}`]);
    expect(await row(left.id)).toMatchObject({ status: 'SENT' });
    expect(await row(inHand.id)).toMatchObject({ status: 'SENDING' });
  });

  it('gives up on a mail nobody sent for two days', async () => {
    const { worker, fetch, now } = setup();
    const old = await queued({ createdAt: new Date(now() - 49 * HOUR) });
    const young = await queued({ createdAt: new Date(now() - 47 * HOUR) });

    await worker.runOnce();

    expect(fetch.mock.calls.map(keyOf)).toEqual([`outbox/${young.id}`]);
    expect(await row(old.id)).toMatchObject({ status: 'FAILED', lastError: 'expired' });
    expect(await audits(old.id)).toMatchObject([{ action: 'email.failed' }]);
  });

  it('forgets what was sent or given up on after thirty days', async () => {
    const { worker, now } = setup();
    const at = (days: number) => ({ createdAt: new Date(now() - days * DAY) });
    const sent = await queued({ status: 'SENT', ...at(31) });
    const failed = await queued({ status: 'FAILED', ...at(31) });
    const recent = await queued({ status: 'SENT', ...at(29) });

    await worker.runOnce();

    const kept = await prisma.emailOutbox.findMany({ select: { id: true } });
    expect(kept).toEqual([{ id: recent.id }]);
    expect([sent.id, failed.id]).not.toContain(recent.id);
  });
});

describe('a running worker', () => {
  function started(fetch?: ReturnType<typeof vi.fn<typeof globalThis.fetch>>) {
    const made = setup(fetch);
    // The clock of a running worker is the real one.
    const send = createResendSender({ apiKey, from, fetch: made.fetch });
    const worker = createEmailWorker({ prisma, send, log: made.log });
    onTestFinished(() => worker.stop());
    return { ...made, worker };
  }

  const due = () => ({ nextAttemptAt: new Date(Date.now() - MINUTE) });

  it('sends mail as it arrives, and goes on after a run that failed', async () => {
    const { worker, log } = started();
    const broken = vi
      .spyOn(prisma.emailOutbox, 'updateMany')
      .mockRejectedValueOnce(new Error('database away'));
    onTestFinished(() => broken.mockRestore());

    worker.start(20);
    const mail = await queued(due());

    await vi.waitFor(async () => expect((await row(mail.id)).status).toBe('SENT'));
    expect(log.error).toHaveBeenCalled();
  });

  it('finishes the mail in hand when it is stopped, and starts no other', async () => {
    let arrive: () => void = () => {};
    const slow = vi.fn<typeof globalThis.fetch>(
      () => new Promise((resolve) => (arrive = () => resolve(new Response('{}')))),
    );
    const { worker } = started(slow);
    const first = await queued({ nextAttemptAt: new Date(Date.now() - 2 * MINUTE) });
    const second = await queued(due());
    worker.start(20);
    await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(1));

    let stopped = false;
    const stopping = worker.stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(stopped).toBe(false);
    arrive();
    await stopping;

    expect(await row(first.id)).toMatchObject({ status: 'SENT' });
    expect(await row(second.id)).toMatchObject({ status: 'PENDING' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(slow).toHaveBeenCalledTimes(1);
  });
});

describe('the app', () => {
  const configured = { RESEND_API_KEY: apiKey, EMAIL_FROM: from };

  // Stopping with the app is what keeps a mail in hand from losing the database under it.
  it('sends mail when both are set, and closes only when the mail in hand is done', async () => {
    let arrive: () => void = () => {};
    const slow = vi.fn<typeof globalThis.fetch>(
      () => new Promise((resolve) => (arrive = () => resolve(new Response('{}')))),
    );
    const mail = await queued({ nextAttemptAt: new Date(Date.now() - MINUTE) });
    const app = await startApp();

    startEmail({ app, env: testEnv(configured), prisma, fetch: slow });
    await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(1));
    let closed = false;
    const closing = app.close().then(() => (closed = true));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(closed).toBe(false);
    arrive();
    await closing;
    expect(await row(mail.id)).toMatchObject({ status: 'SENT' });
    expect((slow.mock.calls[0]?.[1]?.body as string) ?? '').toContain(from);
  });

  it('leaves mail waiting, and says so once, when they are not', async () => {
    const mail = await queued({ nextAttemptAt: new Date(Date.now() - MINUTE) });
    const app = await startApp();
    const warn = vi.spyOn(app.log, 'warn');
    const never = vi.fn<typeof globalThis.fetch>();

    startEmail({ app, env: testEnv(), prisma, fetch: never });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(warn.mock.calls).toEqual([['email is not configured; messages wait in the outbox']]);
    expect(never).not.toHaveBeenCalled();
    expect(await row(mail.id)).toMatchObject({ status: 'PENDING', attempts: 0 });
  });
});
