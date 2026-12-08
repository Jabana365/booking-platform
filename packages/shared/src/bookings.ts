import { z } from 'zod';
import { emailSchema, nameSchema } from './auth.js';
import { phoneSchema, textSchema } from './catalog.js';
import {
  bookingStatusSchema,
  inquiryStatusSchema,
  type BookingStatus,
  type InquiryStatus,
} from './enums.js';
import type { PaymentDto } from './payments.js';
import { slugSchema } from './tenants.js';

// A browser sends the same key with the same request until it hears that it arrived. Loose, because
// a request carries many other headers.
export const requestKeyHeadersSchema = z.looseObject({ 'idempotency-key': z.uuid().optional() });

export const createBookingSchema = z.strictObject({
  slotId: z.uuid(),
  partySize: z.int().min(1).max(100),
  customerName: nameSchema,
  customerEmail: emailSchema,
  customerPhone: phoneSchema.optional(),
  notes: textSchema(1000).optional(),
});

// A booking starts as PENDING or AWAITING_PAYMENT and never returns to either; only its payment
// takes it out of AWAITING_PAYMENT to CONFIRMED.
export const updateBookingStatusSchema = z.strictObject({
  status: bookingStatusSchema.exclude(['PENDING', 'AWAITING_PAYMENT']),
});

export const createInquirySchema = z.strictObject({
  packageSlug: slugSchema.optional(),
  name: nameSchema,
  email: emailSchema,
  phone: phoneSchema.optional(),
  message: textSchema(2000),
});

export const updateInquiryStatusSchema = z.strictObject({ status: inquiryStatusSchema });

// The cursor is the id of the last row of the previous page.
const page = {
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
};

// A day in the business's own calendar. `z.iso.date()` refuses a day that does not exist.
export const dayParamSchema = z.iso.date();

const days = { from: dayParamSchema.optional(), to: dayParamSchema.optional() };
const inOrder = ({ from, to }: { from?: string | undefined; to?: string | undefined }) =>
  from === undefined || to === undefined || from <= to;
const notInOrder = { error: 'The first day is after the last', path: ['to'] };

// A payment that expired is not here: its booking is cancelled and is found by its status.
// NONE is a booking with no payment at all, which is every booking of the request flow.
export const BOOKING_PAYMENT_FILTERS = ['OPEN', 'PAID', 'REFUNDED', 'REFUND_FAILED', 'NONE'] as const;
export const bookingPaymentFilterSchema = z.enum(BOOKING_PAYMENT_FILTERS);
export type BookingPaymentFilter = z.infer<typeof bookingPaymentFilterSchema>;

export const listBookingsQuerySchema = z
  .strictObject({
    status: bookingStatusSchema.optional(),
    // Only bookings whose slot has started, which are the ones that can be completed.
    started: z.literal('true').optional(),
    // The days the departure falls on, both included.
    ...days,
    packageId: z.uuid().optional(),
    payment: bookingPaymentFilterSchema.optional(),
    ...page,
  })
  .refine(inOrder, notInOrder);

export const listInquiriesQuerySchema = z
  .strictObject({
    status: inquiryStatusSchema.optional(),
    // The days the question was asked on, both included.
    ...days,
    packageId: z.uuid().optional(),
    ...page,
  })
  .refine(inOrder, notInOrder);

export interface BookingConfirmationDto {
  reference: string;
  status: BookingStatus;
  packageTitle: string;
  startsAt: string;
  partySize: number;
  totalCents: number;
  currency: string;
  // At a business that takes payment: where to pay, until when the places are held.
  payment: { sessionId: string; url: string; expiresAt: string } | null;
}

// Customer fields are null once a person has been erased.
export interface BookingDto {
  id: string;
  reference: string;
  status: BookingStatus;
  partySize: number;
  totalCents: number;
  currency: string;
  customerName: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  notes: string | null;
  createdAt: string;
  slot: { id: string; startsAt: string; packageId: string; packageTitle: string };
  payment: PaymentDto | null;
}

export interface InquiryDto {
  id: string;
  status: InquiryStatus;
  packageId: string | null;
  packageTitle: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  message: string | null;
  createdAt: string;
}
