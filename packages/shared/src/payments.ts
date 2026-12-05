import { z } from 'zod';
import type { BookingStatus, PaymentStatus } from './enums.js';
import { slugSchema } from './tenants.js';

// What the business sees of a booking's payment. The failure is Stripe's reason, when a refund failed.
export interface PaymentDto {
  status: PaymentStatus;
  amountCents: number;
  currency: string;
  refundFailure: string | null;
}

// What a visitor coming back from Stripe is told, found by the Checkout Session they paid in.
export interface PaymentStateDto {
  status: BookingStatus;
  reference: string;
}

// Checkout Session ids are long and random: knowing one is what lets a visitor ask about it.
export const checkoutParamsSchema = z.strictObject({
  tenantSlug: slugSchema,
  sessionId: z.string().regex(/^cs_(test|live)_[A-Za-z0-9]{10,200}$/),
});

export interface StripeConnectionDto {
  connected: boolean;
  chargesEnabled: boolean;
}
