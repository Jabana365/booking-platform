import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { EnvError, loadEnv, type Env } from './config/env.js';
import { startEmail } from './modules/email/worker.js';
import { startHoldSweep } from './modules/payments/sweep.js';
import { startPhotoSweep } from './modules/photos/sweep.js';
import { createPrisma } from './plugins/prisma.js';
import { closeRedis, createRedis } from './plugins/redis.js';
import { createStorage } from './plugins/storage.js';
import { createPayments } from './plugins/stripe.js';
import { createShutdown } from './shutdown.js';

function readEnv(): Env {
  // Convenience for local runs; in containers the variables are already set and there is no file.
  const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  try {
    return loadEnv(process.env);
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}

const env = readEnv();
const prisma = createPrisma(env.DATABASE_URL, env.DB_POOL_MAX);
const redis = createRedis(env.REDIS_URL);
// One client for the requests and the sweep.
const payments = env.stripe === null ? null : createPayments(env.stripe);
const app = await buildApp({ env, prisma, redis, ...(payments && { payments }) });
startEmail({ app, env, prisma });
startHoldSweep({ app, prisma, payments, origin: env.APP_ORIGIN });
startPhotoSweep({ app, prisma, storage: env.storage === null ? null : createStorage(env.storage) });

const shutdown = createShutdown({
  app,
  closers: [() => prisma.$disconnect(), () => closeRedis(redis)],
  exit: (code) => process.exit(code),
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => void shutdown());
}

await app.listen({ port: env.API_PORT, host: '0.0.0.0' });
