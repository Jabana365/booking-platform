import type { FastifyInstance } from 'fastify';

export function createShutdown({
  app,
  closers,
  exit,
  timeoutMs = 10_000,
}: {
  app: FastifyInstance;
  closers: Array<() => Promise<unknown>>;
  exit: (code: number) => void;
  timeoutMs?: number;
}): () => Promise<void> {
  // Drain requests first: they may still need the database and Redis.
  async function closeAll(): Promise<number> {
    // Closing only drops connections that are idle at that moment. One that finishes a request
    // afterwards would stay open for the whole 72 s keep-alive, so keep sweeping until closed.
    const sweep = setInterval(() => app.server.closeIdleConnections(), 100);
    try {
      await app.close();
    } finally {
      clearInterval(sweep);
    }
    const results = await Promise.allSettled(closers.map((close) => close()));
    const failures = results.filter((result) => result.status === 'rejected');
    for (const failure of failures) app.log.error({ err: failure.reason }, 'failed to close');
    return failures.length > 0 ? 1 : 0;
  }

  async function run(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<number>((resolve) => {
      timer = setTimeout(() => {
        app.log.error('shutdown timed out');
        resolve(1);
      }, timeoutMs);
    });
    const code = await Promise.race([
      closeAll().catch((error: unknown) => {
        app.log.error({ err: error }, 'shutdown failed');
        return 1;
      }),
      deadline,
    ]);
    clearTimeout(timer);
    exit(code);
  }

  let running: Promise<void> | undefined;
  return () => (running ??= run());
}
