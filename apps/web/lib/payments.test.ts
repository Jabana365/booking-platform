import { describe, expect, it } from 'vitest';
import { connectionLabel, paymentLabel, waitingFor } from './payments';

describe('payments, in words', () => {
  it.each([
    ['OPEN', 'Awaiting payment'],
    ['PAID', 'Paid'],
    ['EXPIRED', 'Not paid'],
    ['REFUNDED', 'Refunded'],
    ['REFUND_FAILED', 'Refund failed'],
  ] as const)('a payment %s reads %s', (status, label) => {
    expect(paymentLabel(status)).toBe(label);
  });

  it.each([
    [{ connected: false, chargesEnabled: false }, 'Not connected'],
    [{ connected: true, chargesEnabled: false }, 'Onboarding not finished'],
    [{ connected: true, chargesEnabled: true }, 'Taking payments'],
  ])('a connection %j reads %s', (connection, label) => {
    expect(connectionLabel(connection)).toBe(label);
  });

  it('a hold is open until the moment it runs out, then over', () => {
    const expiresAt = '2030-01-01T10:30:00.000Z';
    expect(waitingFor({ expiresAt }, new Date('2030-01-01T10:29:59.999Z'))).toBe('open');
    expect(waitingFor({ expiresAt }, new Date('2030-01-01T10:30:00.000Z'))).toBe('over');
    expect(waitingFor({ expiresAt }, new Date('2030-01-01T11:00:00.000Z'))).toBe('over');
  });
});
