import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['**/dist/**', '**/.next/**', '**/src/generated/**', '.superpowers/**']),
  js.configs.recommended,
  tseslint.configs.strict,
);
