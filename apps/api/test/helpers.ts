import { loadEnv, type Env } from '../src/config/env.js';
import { testDatabaseUrl, testRedisUrl } from './test-env.js';

export function testEnv(overrides: Record<string, string> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: testDatabaseUrl,
    REDIS_URL: testRedisUrl,
    APP_ORIGIN: 'http://localhost',
    JWT_ACCESS_SECRET: 'j'.repeat(32),
    COOKIE_SECRET: 'c'.repeat(32),
    ...overrides,
  });
}
