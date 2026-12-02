import js from '@eslint/js';
import nextPlugin from '@next/eslint-plugin-next';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores([
    '**/dist/**',
    '**/.next/**',
    '**/src/generated/**',
    '**/next-env.d.ts',
    '.superpowers/**',
  ]),
  js.configs.recommended,
  tseslint.configs.strict,
  // Composed by hand: eslint-config-next pulls in eslint-plugin-react, which does not support ESLint 10.
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    extends: [nextPlugin.configs['core-web-vitals'], reactHooks.configs.flat.recommended],
    settings: { next: { rootDir: 'apps/web' } },
  },
);
