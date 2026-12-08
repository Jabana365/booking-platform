import type { PaymentStatus, StripeConnectionDto } from '@booking/shared';

const paymentLabels: Record<PaymentStatus, string> = {
  OPEN: 'Awaiting payment',
  PAID: 'Paid',
  EXPIRED: 'Not paid',
  REFUNDED: 'Refunded',
  REFUND_FAILED: 'Refund failed',
};

export const paymentLabel = (status: PaymentStatus) => paymentLabels[status];

// Whether the places are still held for a visitor who has not paid yet.
export const waitingFor = (payment: { expiresAt: string }, now: Date): 'open' | 'over' =>
  now.getTime() < new Date(payment.expiresAt).getTime() ? 'open' : 'over';

export function connectionLabel({ connected, chargesEnabled }: StripeConnectionDto): string {
  if (!connected) return 'Not connected';
  return chargesEnabled ? 'Taking payments' : 'Onboarding not finished';
}
