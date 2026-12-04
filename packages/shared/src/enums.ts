import { z } from 'zod';

export const ROLES = ['SUPER_ADMIN', 'TENANT_OWNER', 'TENANT_STAFF'] as const;
export const BOOKING_STATUSES = ['PENDING', 'CONFIRMED', 'CANCELLED', 'COMPLETED'] as const;
export const INQUIRY_STATUSES = ['NEW', 'IN_PROGRESS', 'CLOSED'] as const;
export const TENANT_STATUSES = ['ACTIVE', 'SUSPENDED'] as const;

export const roleSchema = z.enum(ROLES);
export const bookingStatusSchema = z.enum(BOOKING_STATUSES);
export const inquiryStatusSchema = z.enum(INQUIRY_STATUSES);
export const tenantStatusSchema = z.enum(TENANT_STATUSES);

export type Role = z.infer<typeof roleSchema>;
export type BookingStatus = z.infer<typeof bookingStatusSchema>;
export type InquiryStatus = z.infer<typeof inquiryStatusSchema>;
export type TenantStatus = z.infer<typeof tenantStatusSchema>;
