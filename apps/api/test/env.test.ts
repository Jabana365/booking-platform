import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EnvError, loadEnv } from '../src/config/env.js';

const base = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://u@localhost:5432/x',
  REDIS_URL: 'redis://localhost:6379',
};

describe('loadEnv', () => {
  it('applies defaults', () => {
    expect(loadEnv(base)).toMatchObject({
      API_PORT: 4000,
      DB_POOL_MAX: 15,
      LOG_LEVEL: 'info',
      TRUST_PROXY: [],
    });
  });

  it('treats empty strings as unset', () => {
    expect(loadEnv({ ...base, API_PORT: '', TRUST_PROXY: '' }).API_PORT).toBe(4000);
  });

  it('reports every bad variable without printing values', () => {
    const run = () =>
      loadEnv({ NODE_ENV: 'test', DATABASE_URL: 'mysql://s3cretvalue@h/x', REDIS_URL: '' });
    expect(run).toThrow(EnvError);
    expect(run).toThrow(/DATABASE_URL[\s\S]*REDIS_URL|REDIS_URL[\s\S]*DATABASE_URL/);
    expect(run).not.toThrow(/s3cretvalue/);
  });

  it('requires NODE_ENV', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: undefined })).toThrow(/NODE_ENV/);
  });

  it.each(['true', '*', '0.0.0.0/0', '::/0', 'caddy', '10.0.0.0/99', '10.0.0.1/', '::1,true'])(
    'rejects TRUST_PROXY=%s',
    (value) => {
      expect(() => loadEnv({ ...base, TRUST_PROXY: value })).toThrow(/TRUST_PROXY/);
    },
  );

  it('accepts a list of IPs and CIDRs', () => {
    expect(loadEnv({ ...base, TRUST_PROXY: '172.28.0.10/32, ::1' }).TRUST_PROXY).toEqual([
      '172.28.0.10/32',
      '::1',
    ]);
  });

  it('requires TRUST_PROXY in production', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'production' })).toThrow(/TRUST_PROXY/);
  });

  it('reports the missing production proxy together with other problems', () => {
    expect(() =>
      loadEnv({ ...base, NODE_ENV: 'production', TRUST_PROXY: ' , ', REDIS_URL: '' }),
    ).toThrow(/REDIS_URL[\s\S]*TRUST_PROXY/);
  });

  it.each(['0', '41', 'abc', '1.5'])('rejects DB_POOL_MAX=%s', (value) => {
    expect(() => loadEnv({ ...base, DB_POOL_MAX: value })).toThrow(/DB_POOL_MAX/);
  });

  it.each([
    ['DATABASE_URL', 'postgresql://'],
    ['REDIS_URL', 'http://localhost:6379'],
    ['API_PORT', '70000'],
    ['LOG_LEVEL', 'verbose'],
  ])('rejects %s=%s', (name, value) => {
    expect(() => loadEnv({ ...base, [name]: value })).toThrow(new RegExp(name));
  });
});

describe('.env.example', () => {
  // Docker Compose reads `NAME=   # text` as the value "# text", which also satisfies its
  // required-variable checks, so an unfilled copy would run with text published in this repository.
  it('has no comment where a value goes', () => {
    const template = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
    expect(template.split('\n').filter((line) => /^\w+=\s*#/.test(line))).toEqual([]);
  });
});
