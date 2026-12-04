import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy } from './csp';

const directives = (policy: string) =>
  Object.fromEntries(
    policy.split('; ').map((directive) => {
      const [name = '', ...sources] = directive.split(' ');
      return [name, sources.join(' ')];
    }),
  );

describe('contentSecurityPolicy', () => {
  it('allows scripts and styles by nonce only, and nothing from elsewhere', () => {
    expect(directives(contentSecurityPolicy('abc', false))).toEqual({
      'default-src': "'self'",
      'script-src': "'self' 'nonce-abc' 'strict-dynamic'",
      'style-src': "'self' 'nonce-abc'",
      'style-src-attr': "'unsafe-inline'",
      'img-src': "'self' data:",
      'font-src': "'self'",
      'connect-src': "'self'",
      'object-src': "'none'",
      'base-uri': "'self'",
      'form-action': "'self'",
      'frame-ancestors': "'none'",
    });
  });

  it('carries the nonce it is given', () => {
    expect(contentSecurityPolicy('one', false)).not.toBe(contentSecurityPolicy('two', false));
  });

  it('loosens only for the development server', () => {
    const dev = directives(contentSecurityPolicy('abc', true));

    expect(dev['script-src']).toBe("'self' 'nonce-abc' 'strict-dynamic' 'unsafe-eval'");
    // A nonce beside 'unsafe-inline' would switch the latter off.
    expect(dev['style-src']).toBe("'self' 'unsafe-inline'");
    expect(dev['connect-src']).toBe("'self' ws:");
  });
});
