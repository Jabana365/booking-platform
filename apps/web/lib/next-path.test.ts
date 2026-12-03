import { describe, expect, it } from 'vitest';
import { safeNext } from './next-path';

describe('safeNext', () => {
  it.each([
    ['/dashboard/bookings?status=PENDING', 'TENANT_STAFF'],
    ['/dashboard', 'TENANT_OWNER'],
    ['/admin', 'SUPER_ADMIN'],
  ] as const)('returns to %s for a %s', (path, role) => {
    expect(safeNext(path, role)).toBe(path);
  });

  it.each([
    null,
    '',
    '//evil.example',
    '//evil.example/dashboard',
    'https://evil.example',
    'https://evil.example/dashboard',
    '/\\evil.example',
    '\\\\evil.example',
    '/\t/evil.example',
    'javascript:alert(1)',
    'dashboard',
    '/dashboardx',
    '/dashboard/../login',
    '/dashboard/%2e%2e/login',
    '/admin',
    '/t/someone',
  ])('sends a member home instead of to %j', (path) => {
    expect(safeNext(path, 'TENANT_STAFF')).toBe('/dashboard');
  });

  it("keeps each role to its own pages", () => {
    expect(safeNext('/dashboard', 'SUPER_ADMIN')).toBe('/admin');
    expect(safeNext(null, 'SUPER_ADMIN')).toBe('/admin');
  });
});
