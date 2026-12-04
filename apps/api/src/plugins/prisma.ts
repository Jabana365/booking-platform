import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

export function createPrisma(databaseUrl: string, poolMax: number): PrismaClient {
  const adapter = new PrismaPg({
    connectionString: databaseUrl,
    max: poolMax,
    // Without a ceiling, an unreachable database leaves requests hanging.
    connectionTimeoutMillis: 2000,
  });
  return new PrismaClient({ adapter });
}
