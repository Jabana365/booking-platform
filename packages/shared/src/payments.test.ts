import { describe, expect, it } from 'vitest';
import { checkoutParamsSchema } from './index.js';

describe('checkout status address', () => {
  const sessionId = 'cs_test_a1B2c3D4e5F6g7H8i9J0';

  it('takes a business and a Checkout Session id', () => {
    expect(checkoutParamsSchema.parse({ tenantSlug: 'desert-tours', sessionId })).toEqual({
      tenantSlug: 'desert-tours',
      sessionId,
    });
  });

  it.each(['cs_x', '../x', 'cs_test_short', `cs_test_${'a'.repeat(201)}`, 'pi_test_a1B2c3D4e5F6g7H8'])(
    'refuses %s',
    (bad) => {
      expect(checkoutParamsSchema.safeParse({ tenantSlug: 'desert-tours', sessionId: bad }).success).toBe(false);
    },
  );

  it('refuses an unknown key', () => {
    expect(checkoutParamsSchema.safeParse({ tenantSlug: 'desert-tours', sessionId, more: '1' }).success).toBe(false);
  });
});
