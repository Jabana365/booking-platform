import { describe, expect, it } from 'vitest';
import {
  BOOKING_STATUSES,
  INQUIRY_STATUSES,
  PAYMENT_STATUSES,
  ROLES,
  TENANT_STATUSES,
  roleSchema,
} from './index.js';

describe('shared enums', () => {
  it('lists the roles and statuses the platform supports', () => {
    expect(ROLES).toEqual(['SUPER_ADMIN', 'TENANT_OWNER', 'TENANT_STAFF']);
    expect(BOOKING_STATUSES).toEqual([
      'PENDING',
      'AWAITING_PAYMENT',
      'CONFIRMED',
      'CANCELLED',
      'COMPLETED',
    ]);
    expect(PAYMENT_STATUSES).toEqual(['OPEN', 'PAID', 'EXPIRED', 'REFUNDED', 'REFUND_FAILED']);
    expect(INQUIRY_STATUSES).toEqual(['NEW', 'IN_PROGRESS', 'CLOSED']);
    expect(TENANT_STATUSES).toEqual(['ACTIVE', 'SUSPENDED']);
  });

  it('rejects a role that does not exist', () => {
    expect(roleSchema.safeParse('ADMIN').success).toBe(false);
  });
});
