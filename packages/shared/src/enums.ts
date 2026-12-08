import { z } from 'zod';

export const ROLES = ['SUPER_ADMIN', 'TENANT_OWNER', 'TENANT_STAFF'] as const;
// AWAITING_PAYMENT: a booking at a business that takes payment, holding its places until paid.
export const BOOKING_STATUSES = [
  'PENDING',
  'AWAITING_PAYMENT',
  'CONFIRMED',
  'CANCELLED',
  'COMPLETED',
] as const;
export const PAYMENT_STATUSES = ['OPEN', 'PAID', 'EXPIRED', 'REFUNDED', 'REFUND_FAILED'] as const;
export const INQUIRY_STATUSES = ['NEW', 'IN_PROGRESS', 'CLOSED'] as const;
export const TENANT_STATUSES = ['ACTIVE', 'SUSPENDED'] as const;

export const roleSchema = z.enum(ROLES);
export const bookingStatusSchema = z.enum(BOOKING_STATUSES);
export const paymentStatusSchema = z.enum(PAYMENT_STATUSES);
export const inquiryStatusSchema = z.enum(INQUIRY_STATUSES);
export const tenantStatusSchema = z.enum(TENANT_STATUSES);

export type Role = z.infer<typeof roleSchema>;
export type BookingStatus = z.infer<typeof bookingStatusSchema>;
export type PaymentStatus = z.infer<typeof paymentStatusSchema>;
export type InquiryStatus = z.infer<typeof inquiryStatusSchema>;
export type TenantStatus = z.infer<typeof tenantStatusSchema>;
