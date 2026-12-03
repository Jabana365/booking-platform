import { describe, expect, it } from 'vitest';
import { loadWebEnv } from './env';

const production = {
  NODE_ENV: 'production',
  API_INTERNAL_URL: 'http://api:4000',
  APP_ORIGIN: 'https://book.example.com',
};

describe('loadWebEnv', () => {
  it('points at the local servers outside production', () => {
    expect(loadWebEnv({ NODE_ENV: 'development' })).toEqual({
      apiUrl: 'http://localhost:4000',
      appOrigin: 'http://localhost:3000',
    });
  });

  it('takes both addresses in production, without trailing slashes', () => {
    expect(loadWebEnv({ ...production, API_INTERNAL_URL: 'http://api:4000/' })).toEqual({
      apiUrl: 'http://api:4000',
      appOrigin: 'https://book.example.com',
    });
  });

  it('names every variable that production lacks', () => {
    expect(() => loadWebEnv({ NODE_ENV: 'production' })).toThrow(/API_INTERNAL_URL.*APP_ORIGIN/);
  });

  it.each(['ftp://files', 'not an address', 'https://book.example.com/path'])(
    'refuses %j as the public origin without repeating it',
    (value) => {
      const load = () => loadWebEnv({ ...production, APP_ORIGIN: value });

      expect(load).toThrow('APP_ORIGIN');
      expect(load).not.toThrow(value);
    },
  );
});
