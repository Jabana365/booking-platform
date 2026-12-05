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
    'ops/sim/.state/**',
  ]),
  js.configs.recommended,
  tseslint.configs.strict,
  // Run by k6, which provides these.
  {
    files: ['ops/k6/**/*.js'],
    languageOptions: { globals: { __ENV: 'readonly', console: 'readonly', crypto: 'readonly' } },
  },
  // Run by Node itself, on the computer that plays the user.
  {
    files: ['ops/sim/**/*.mjs'],
    languageOptions: { globals: { console: 'readonly', process: 'readonly' } },
  },
  {
    files: ['ops/stripe-standin/**/*.mjs'],
    languageOptions: {
      globals: {
        console: 'readonly',
        crypto: 'readonly',
        fetch: 'readonly',
        process: 'readonly',
        setTimeout: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
      },
    },
  },
  // Composed by hand: eslint-config-next pulls in eslint-plugin-react, which does not support ESLint 10.
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    extends: [nextPlugin.configs['core-web-vitals'], reactHooks.configs.flat.recommended],
    settings: { next: { rootDir: 'apps/web' } },
  },
);
