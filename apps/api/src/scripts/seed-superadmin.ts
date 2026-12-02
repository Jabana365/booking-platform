import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EnvError, loadSeedEnv } from '../config/env.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { writeAudit } from '../modules/audit/repository.js';
import { hashPassword } from '../modules/auth/password.js';
import { createUser, findUserByEmail } from '../modules/tenants/repository.js';
import { createPrisma } from '../plugins/prisma.js';

// Safe to repeat. An existing account keeps its password: otherwise a bootstrap value left in the
// environment would undo a later password change.
export async function seedSuperAdmin(
  prisma: PrismaClient,
  { email, password }: { email: string; password: string },
): Promise<'created' | 'exists'> {
  const existing = await findUserByEmail(prisma, email);
  if (existing) {
    if (existing.role !== 'SUPER_ADMIN') {
      throw new Error('SUPERADMIN_EMAIL belongs to an account that is not a super admin');
    }
    return 'exists';
  }
  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (tx) => {
    const user = await createUser(tx, {
      tenantId: null,
      role: 'SUPER_ADMIN',
      email,
      name: 'Super admin',
      passwordHash,
    });
    await writeAudit(tx, {
      tenantId: null,
      actorUserId: null,
      action: 'user.superadmin_seeded',
      entityType: 'User',
      entityId: user.id,
    });
  });
  return 'created';
}

function readSeedEnv() {
  // Convenience for local runs; in containers the variables are already set and there is no file.
  const rootEnv = fileURLToPath(new URL('../../../../.env', import.meta.url));
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  try {
    return loadSeedEnv(process.env);
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}

// Tests import the function above, which must not run the script.
if (import.meta.main) {
  const env = readSeedEnv();
  const prisma = createPrisma(env.DATABASE_URL, 1);
  try {
    const result = await seedSuperAdmin(prisma, {
      email: env.SUPERADMIN_EMAIL,
      password: env.SUPERADMIN_BOOTSTRAP_PASSWORD,
    });
    process.stdout.write(`${result}\n`);
  } finally {
    await prisma.$disconnect();
  }
}
