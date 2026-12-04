import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testDatabaseUrl, workerDatabaseUrl } from './test-env.js';

export default function setup(): void {
  for (const url of [testDatabaseUrl, workerDatabaseUrl]) {
    // Guard against pointing the suite at a database that holds real data.
    if (!new URL(url).pathname.endsWith('_test')) {
      throw new Error('Refusing to run tests: the test database name must end in "_test".');
    }
    // Creates the database first when there is none.
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, DATABASE_URL: url },
      stdio: 'pipe',
    });
  }
}
