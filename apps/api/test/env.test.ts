import { readFileSync } from 'node:fs';
import { loginSchema } from '@booking/shared';
import { describe, expect, it } from 'vitest';
import { EnvError, loadEnv, loadSeedEnv } from '../src/config/env.js';

const base = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://u@localhost:5432/x',
  REDIS_URL: 'redis://localhost:6379',
  APP_ORIGIN: 'http://localhost',
  JWT_ACCESS_SECRET: 'j'.repeat(32),
  COOKIE_SECRET: 'c'.repeat(32),
};

describe('loadEnv', () => {
  it('applies defaults', () => {
    expect(loadEnv(base)).toMatchObject({
      API_PORT: 4000,
      DB_POOL_MAX: 15,
      LOG_LEVEL: 'info',
      TRUST_PROXY: [],
      CORS_ORIGINS: [],
      ACCESS_TOKEN_TTL: 900,
      REFRESH_TOKEN_TTL_DAYS: 14,
      REFRESH_REUSE_GRACE_SECONDS: 10,
      CATALOG_CACHE_TTL_SECONDS: 300,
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

  it.each([
    'true',
    '*',
    '0.0.0.0/0',
    '::/0',
    'caddy',
    '10.0.0.0/99',
    '10.0.0.1/',
    '::1,true',
    '0.0.0.0',
    '::',
    '0:0:0:0:0:0:0:0',
    '0.0.0.0/1',
    '10.0.0.0/7',
    '2001:db8::/31',
    '::ffff:0.0.0.0/96',
    '::ffff:a00:1',
  ])('rejects TRUST_PROXY=%s', (value) => {
    expect(() => loadEnv({ ...base, TRUST_PROXY: value })).toThrow(/TRUST_PROXY/);
  });

  it.each(['10.0.0.0/8', '2001:db8::/32'])('accepts TRUST_PROXY=%s', (value) => {
    expect(loadEnv({ ...base, TRUST_PROXY: value }).TRUST_PROXY).toEqual([value]);
  });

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

  it.each([
    'https://book.example.com',
    'http://localhost',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ])('accepts APP_ORIGIN=%s', (value) => {
    expect(loadEnv({ ...base, APP_ORIGIN: value }).APP_ORIGIN).toBe(value);
  });

  it.each([
    'http://book.example.com',
    'http://localhost.example.com',
    'https://book.example.com/app',
    'https://book.example.com/',
    'book.example.com',
    'ftp://localhost',
  ])('rejects APP_ORIGIN=%s', (value) => {
    expect(() => loadEnv({ ...base, APP_ORIGIN: value })).toThrow(/APP_ORIGIN/);
  });

  it('requires APP_ORIGIN', () => {
    expect(() => loadEnv({ ...base, APP_ORIGIN: undefined })).toThrow(/APP_ORIGIN/);
  });

  it('accepts a list of extra origins', () => {
    expect(
      loadEnv({ ...base, CORS_ORIGINS: 'https://admin.example.com, http://localhost:3000' })
        .CORS_ORIGINS,
    ).toEqual(['https://admin.example.com', 'http://localhost:3000']);
  });

  it.each([
    '*',
    'https://admin.example.com,*',
    'http://book.example.com',
    'https://admin.example.com/app',
  ])('rejects CORS_ORIGINS=%s', (value) => {
    expect(() => loadEnv({ ...base, CORS_ORIGINS: value })).toThrow(/CORS_ORIGINS/);
  });

  describe.each(['JWT_ACCESS_SECRET', 'COOKIE_SECRET'])('%s', (name) => {
    it.each([undefined, '', 's'.repeat(31)])('is rejected as %j', (value) => {
      expect(() => loadEnv({ ...base, [name]: value })).toThrow(new RegExp(name));
    });
  });

  it('requires the two secrets to differ, even when other variables are wrong', () => {
    const shared = 's3cretvalue'.repeat(4);
    const run = () =>
      loadEnv({ ...base, JWT_ACCESS_SECRET: shared, COOKIE_SECRET: shared, REDIS_URL: '' });
    expect(run).toThrow(/REDIS_URL[\s\S]*COOKIE_SECRET: must differ from JWT_ACCESS_SECRET/);
    expect(run).not.toThrow(/s3cretvalue/);
  });

  it('names weak secrets without printing them', () => {
    const run = () =>
      loadEnv({ ...base, JWT_ACCESS_SECRET: 's3cretjwt', COOKIE_SECRET: 's3cretjar' });
    expect(run).toThrow(/JWT_ACCESS_SECRET[\s\S]*COOKIE_SECRET/);
    expect(run).not.toThrow(/s3cret/);
  });

  it.each([
    ['15m', 900],
    ['90s', 90],
    ['60s', 60],
    ['60m', 3600],
  ])('reads ACCESS_TOKEN_TTL=%s as %i seconds', (value, seconds) => {
    expect(loadEnv({ ...base, ACCESS_TOKEN_TTL: value }).ACCESS_TOKEN_TTL).toBe(seconds);
  });

  it.each(['2h', '15', 'm', '1.5m', '-5m', '59s', '61m'])('rejects ACCESS_TOKEN_TTL=%s', (value) => {
    expect(() => loadEnv({ ...base, ACCESS_TOKEN_TTL: value })).toThrow(/ACCESS_TOKEN_TTL/);
  });

  it.each([
    ['REFRESH_TOKEN_TTL_DAYS', 1],
    ['REFRESH_TOKEN_TTL_DAYS', 90],
    ['REFRESH_REUSE_GRACE_SECONDS', 0],
    ['REFRESH_REUSE_GRACE_SECONDS', 60],
    ['CATALOG_CACHE_TTL_SECONDS', 0],
    ['CATALOG_CACHE_TTL_SECONDS', 3600],
  ] as const)('accepts %s=%i', (name, value) => {
    expect(loadEnv({ ...base, [name]: String(value) })[name]).toBe(value);
  });

  it.each([
    ['REFRESH_TOKEN_TTL_DAYS', '0'],
    ['REFRESH_TOKEN_TTL_DAYS', '91'],
    ['REFRESH_TOKEN_TTL_DAYS', '1.5'],
    ['REFRESH_REUSE_GRACE_SECONDS', '-1'],
    ['REFRESH_REUSE_GRACE_SECONDS', '61'],
    ['REFRESH_REUSE_GRACE_SECONDS', 'abc'],
    ['CATALOG_CACHE_TTL_SECONDS', '-1'],
    ['CATALOG_CACHE_TTL_SECONDS', '3601'],
    ['CATALOG_CACHE_TTL_SECONDS', '1.5'],
  ])('rejects %s=%s', (name, value) => {
    expect(() => loadEnv({ ...base, [name]: value })).toThrow(new RegExp(name));
  });
});

describe('sending email', () => {
  const key = 're_s3cretvalue';
  const sender = 's3cret sender <s3cret@example.com>';

  it('is configured by the key and the sender together', () => {
    expect(loadEnv({ ...base, RESEND_API_KEY: key, EMAIL_FROM: sender })).toMatchObject({
      RESEND_API_KEY: key,
      EMAIL_FROM: sender,
    });
  });

  it('is off when neither is set, and empty counts as unset', () => {
    for (const source of [base, { ...base, RESEND_API_KEY: '', EMAIL_FROM: '' }]) {
      const env = loadEnv(source);
      expect([env.RESEND_API_KEY, env.EMAIL_FROM]).toEqual([undefined, undefined]);
    }
  });

  it.each([
    ['RESEND_API_KEY', { RESEND_API_KEY: key, EMAIL_FROM: '' }],
    ['EMAIL_FROM', { EMAIL_FROM: sender }],
  ])('is refused with %s alone, naming both and printing neither', (_n, one) => {
    const run = () => loadEnv({ ...base, ...one });

    expect(run).toThrow(/RESEND_API_KEY and EMAIL_FROM: set both or neither/);
    expect(run).not.toThrow(/s3cret/);
  });
});

describe('photo storage', () => {
  const photos = {
    PHOTOS_ENDPOINT: 'https://ams3.digitaloceanspaces.com',
    PHOTOS_REGION: 'ams3',
    PHOTOS_BUCKET: 'photos',
    PHOTOS_KEY: 's3cretkey',
    PHOTOS_SECRET: 's3cretsecret',
    MEDIA_BASE_URL: 'https://media.example.com/photos',
  };

  it('is configured by all its settings together', () => {
    expect(loadEnv({ ...base, ...photos }).storage).toEqual({
      endpoint: 'https://ams3.digitaloceanspaces.com',
      uploadEndpoint: 'https://ams3.digitaloceanspaces.com',
      region: 'ams3',
      bucket: 'photos',
      key: 's3cretkey',
      secret: 's3cretsecret',
      mediaBaseUrl: 'https://media.example.com/photos',
    });
  });

  it('may upload through another address than the API uses', () => {
    const env = loadEnv({ ...base, ...photos, PHOTOS_UPLOAD_ENDPOINT: 'http://localhost:59000' });
    expect(env.storage?.uploadEndpoint).toBe('http://localhost:59000');
  });

  it('is off when none is set, and empty counts as unset', () => {
    expect(loadEnv(base).storage).toBeNull();
    const empty = Object.fromEntries(Object.keys(photos).map((name) => [name, '']));
    expect(loadEnv({ ...base, ...empty }).storage).toBeNull();
  });

  it.each(Object.keys(photos))('is refused without %s, printing no value', (name) => {
    const run = () => loadEnv({ ...base, ...photos, [name]: '' });
    expect(run).toThrow(/PHOTOS_\* and MEDIA_BASE_URL: set all or none/);
    expect(run).not.toThrow(/s3cret/);
  });

  it.each([
    ['PHOTOS_ENDPOINT', 'ftp://example.com'],
    ['PHOTOS_ENDPOINT', 'https://example.com/path'],
    ['PHOTOS_UPLOAD_ENDPOINT', 'example.com'],
    ['MEDIA_BASE_URL', 'javascript:alert(1)'],
    ['MEDIA_BASE_URL', 'https://media.example.com/photos/'],
  ])('rejects %s=%s', (name, value) => {
    expect(() => loadEnv({ ...base, ...photos, [name]: value })).toThrow(new RegExp(name));
  });

  it('has a 5 MB upload limit by default, within bounds', () => {
    expect(loadEnv(base).UPLOAD_MAX_BYTES).toBe(5_242_880);
    expect(loadEnv({ ...base, UPLOAD_MAX_BYTES: '20971520' }).UPLOAD_MAX_BYTES).toBe(20_971_520);
    for (const value of ['0', '20971521', '1.5']) {
      expect(() => loadEnv({ ...base, UPLOAD_MAX_BYTES: value })).toThrow(/UPLOAD_MAX_BYTES/);
    }
  });
});

describe('payments', () => {
  const stripe = { STRIPE_SECRET_KEY: 'sk_test_s3cret', STRIPE_WEBHOOK_SECRET: 'whsec_s3cret' };

  it('Stripe settings come together or not at all', () => {
    expect(loadEnv({ ...base, ...stripe }).stripe).toEqual({
      secretKey: 'sk_test_s3cret',
      webhookSecret: 'whsec_s3cret',
      feeBps: 0,
    });
    expect(loadEnv(base).stripe).toBeNull();
    for (const name of Object.keys(stripe)) {
      const run = () => loadEnv({ ...base, ...stripe, [name]: '' });
      expect(run).toThrow(/STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET: set both or neither/);
      expect(run).not.toThrow(/s3cret/);
    }
  });

  it('may reach Stripe at the stand-in', () => {
    const env = loadEnv({ ...base, ...stripe, STRIPE_API_URL: 'http://stripe:12111' });
    expect(env.stripe?.apiUrl).toBe('http://stripe:12111');
    expect(() => loadEnv({ ...base, ...stripe, STRIPE_API_URL: 'stripe:12111' })).toThrow(/STRIPE_API_URL/);
  });

  it.each(['sk_live_s3cret', 'rk_live_s3cret'])('a live key is refused: %s', (key) => {
    const run = () => loadEnv({ ...base, ...stripe, STRIPE_SECRET_KEY: key });
    expect(run).toThrow(/STRIPE_SECRET_KEY/);
    expect(run).not.toThrow(/s3cret/);
  });

  it('PLATFORM_FEE_BPS defaults to 0 and stays within 0 and 10000', () => {
    expect(loadEnv(base).PLATFORM_FEE_BPS).toBe(0);
    expect(loadEnv({ ...base, ...stripe, PLATFORM_FEE_BPS: '250' }).stripe?.feeBps).toBe(250);
    for (const value of ['-1', '10001', '2.5']) {
      expect(() => loadEnv({ ...base, PLATFORM_FEE_BPS: value })).toThrow(/PLATFORM_FEE_BPS/);
    }
  });
});

describe('loadSeedEnv', () => {
  const seed = {
    DATABASE_URL: 'postgresql://u@localhost:5432/x',
    SUPERADMIN_EMAIL: 'admin@example.com',
    SUPERADMIN_BOOTSTRAP_PASSWORD: 'p'.repeat(12),
  };

  it('normalises the email, keeps the password as typed and returns nothing else', () => {
    expect(
      loadSeedEnv({
        ...seed,
        NODE_ENV: 'production',
        SUPERADMIN_EMAIL: '  Admin@Example.COM ',
        SUPERADMIN_BOOTSTRAP_PASSWORD: '  padded pass  ',
      }),
    ).toEqual({ ...seed, SUPERADMIN_BOOTSTRAP_PASSWORD: '  padded pass  ' });
  });

  it('accepts a 128 character password', () => {
    const password = 'p'.repeat(128);
    expect(
      loadSeedEnv({ ...seed, SUPERADMIN_BOOTSTRAP_PASSWORD: password })
        .SUPERADMIN_BOOTSTRAP_PASSWORD,
    ).toBe(password);
  });

  it.each([
    ['DATABASE_URL', 'mysql://h/x'],
    ['SUPERADMIN_EMAIL', 'not-an-email'],
    ['SUPERADMIN_BOOTSTRAP_PASSWORD', 'p'.repeat(11)],
    ['SUPERADMIN_BOOTSTRAP_PASSWORD', 'p'.repeat(129)],
  ])('rejects %s=%s', (name, value) => {
    expect(() => loadSeedEnv({ ...seed, [name]: value })).toThrow(new RegExp(name));
  });

  // A seeded account that login's own limits refuse could never be used.
  it('rejects a 129 character seed password, which login would refuse', () => {
    const password = 'p'.repeat(129);
    const run = () => loadSeedEnv({ ...seed, SUPERADMIN_BOOTSTRAP_PASSWORD: password });
    expect(loginSchema.safeParse({ email: seed.SUPERADMIN_EMAIL, password }).success).toBe(false);
    expect(run).toThrow(/SUPERADMIN_BOOTSTRAP_PASSWORD/);
    expect(run).not.toThrow(new RegExp(password));
  });

  it('rejects a seed email longer than login accepts', () => {
    const email = `${'s3cret'.repeat(42)}@example.com`;
    const run = () => loadSeedEnv({ ...seed, SUPERADMIN_EMAIL: email });
    expect(loginSchema.safeParse({ email, password: 'x' }).success).toBe(false);
    expect(run).toThrow(/SUPERADMIN_EMAIL/);
    expect(run).not.toThrow(/s3cret/);
  });

  it('names every missing variable', () => {
    const run = () => loadSeedEnv({ SUPERADMIN_EMAIL: '' });
    expect(run).toThrow(EnvError);
    expect(run).toThrow(/DATABASE_URL/);
    expect(run).toThrow(/SUPERADMIN_EMAIL/);
    expect(run).toThrow(/SUPERADMIN_BOOTSTRAP_PASSWORD/);
  });

  it('never prints the values it rejects', () => {
    const run = () =>
      loadSeedEnv({
        DATABASE_URL: 'mysql://s3cretdb@h/x',
        SUPERADMIN_EMAIL: 's3cretmail',
        SUPERADMIN_BOOTSTRAP_PASSWORD: 's3cretpw',
      });
    expect(run).toThrow(EnvError);
    expect(run).not.toThrow(/s3cret/);
  });
});

describe('.env.example', () => {
  // Docker Compose reads `NAME=   # text` as the value "# text", which also satisfies its
  // required-variable checks, so an unfilled copy would run with text published in this repository.
  it('has no comment where a value goes', () => {
    const template = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
    expect(template.split('\n').filter((line) => /^\w+=\s*#/.test(line))).toEqual([]);
  });

  it('declares COOKIE_SECRET without a value', () => {
    const template = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
    expect(template).toMatch(/^COOKIE_SECRET=$/m);
  });
});
