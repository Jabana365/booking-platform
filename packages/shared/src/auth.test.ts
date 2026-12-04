import { describe, expect, it } from 'vitest';
import {
  changePasswordSchema,
  emailSchema,
  loginSchema,
  nameSchema,
  passwordSchema,
} from './index.js';

const domain = '@example.com';
const longestEmail = 'a'.repeat(254 - domain.length) + domain;

describe('emailSchema', () => {
  it('trims and lowercases, so one address means one account', () => {
    expect(emailSchema.parse('  Owner@Example.COM ')).toBe('owner@example.com');
  });

  it('measures the 254 character limit after trimming', () => {
    expect(emailSchema.parse(`  ${longestEmail}  `)).toBe(longestEmail);
    expect(emailSchema.safeParse(`a${longestEmail}`).success).toBe(false);
  });

  it.each(['', 'owner', 'owner@', '@example.com', 'ow ner@example.com'])('rejects %j', (value) => {
    expect(emailSchema.safeParse(value).success).toBe(false);
  });
});

describe('passwordSchema', () => {
  it.each([
    [11, false],
    [12, true],
    [128, true],
    [129, false],
  ])('judges a %i character password as %s', (length, valid) => {
    expect(passwordSchema.safeParse('a'.repeat(length)).success).toBe(valid);
  });

  it('keeps surrounding spaces', () => {
    expect(passwordSchema.parse('  padded pass  ')).toBe('  padded pass  ');
  });
});

describe('nameSchema', () => {
  it('trims and keeps 1 to 100 characters', () => {
    expect(nameSchema.parse('  Amal  ')).toBe('Amal');
    expect(nameSchema.safeParse(` ${'a'.repeat(100)} `).success).toBe(true);
    expect(nameSchema.safeParse('a'.repeat(101)).success).toBe(false);
    expect(nameSchema.safeParse('   ').success).toBe(false);
  });

  // PostgreSQL refuses U+0000 and stores a lone surrogate as U+FFFD.
  it.each(['a\u0000b', 'a\ud800b', 'a\nb'])('rejects %j', (value) => {
    expect(nameSchema.safeParse(value).error?.issues).toMatchObject([
      { message: 'must not contain control characters' },
    ]);
  });

  it('keeps non-Latin text and joined emoji', () => {
    const name = 'أمل 旅行 \u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}';
    expect(nameSchema.parse(name)).toBe(name);
  });
});

describe('loginSchema', () => {
  const login = { email: 'a@example.com', password: 'x' };

  it('normalises the email and keeps the password as typed', () => {
    expect(loginSchema.parse({ email: ' A@Example.com ', password: ' x ' })).toEqual({
      email: 'a@example.com',
      password: ' x ',
    });
  });

  it('does not apply the new-password minimum, but caps what gets hashed', () => {
    expect(loginSchema.safeParse(login).success).toBe(true);
    expect(loginSchema.safeParse({ ...login, password: 'x'.repeat(128) }).success).toBe(true);
    expect(loginSchema.safeParse({ ...login, password: 'x'.repeat(129) }).success).toBe(false);
    expect(loginSchema.safeParse({ ...login, password: '' }).success).toBe(false);
  });

  it('rejects unknown keys', () => {
    expect(loginSchema.safeParse({ ...login, role: 'SUPER_ADMIN' }).success).toBe(false);
  });
});

describe('changePasswordSchema', () => {
  const change = { currentPassword: 'x', newPassword: 'n'.repeat(12) };

  it('accepts a short current password and a long enough new one', () => {
    expect(changePasswordSchema.parse(change)).toEqual(change);
  });

  it.each([
    ['currentPassword', ''],
    ['currentPassword', 'x'.repeat(129)],
    ['newPassword', 'n'.repeat(11)],
    ['newPassword', 'n'.repeat(129)],
  ])('rejects a bad %s', (field, value) => {
    const result = changePasswordSchema.safeParse({ ...change, [field]: value });
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([[field]]);
  });

  it('requires the new password to differ', () => {
    const password = 'p'.repeat(12);
    const result = changePasswordSchema.safeParse({
      currentPassword: password,
      newPassword: password,
    });
    expect(result.error?.issues).toMatchObject([
      { path: ['newPassword'], message: 'must differ from the current password' },
    ]);
  });

  it('rejects unknown keys', () => {
    expect(changePasswordSchema.safeParse({ ...change, userId: 'x' }).success).toBe(false);
  });
});
