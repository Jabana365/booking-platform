import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { envNames } from '../src/config/env.js';

describe('docker-compose.yml', () => {
  // The api service lists its variables one by one, so a new one is easily left behind.
  it('passes the API every variable it reads', () => {
    const compose = readFileSync(new URL('../../../docker-compose.yml', import.meta.url), 'utf8');
    const service = compose.slice(compose.indexOf('\n  api:\n'), compose.indexOf('\n  db:\n'));
    const passed = [...service.matchAll(/^ {6}([A-Z][A-Z0-9_]*):/gm)].map(([, name]) => name);

    expect(passed).toContain('DATABASE_URL');
    expect(passed).toEqual(expect.arrayContaining(envNames));
    expect(envNames).toContain('RATE_LIMIT_IP_PER_MIN');
  });
});
