import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': import.meta.dirname } },
  // Playwright's specs under e2e/ are not Vitest's.
  test: { include: [path.join('lib', '**', '*.test.ts')] },
});
