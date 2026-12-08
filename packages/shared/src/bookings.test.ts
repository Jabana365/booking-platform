import { describe, expect, it } from 'vitest';
import {
  createBookingSchema,
  createInquirySchema,
  dayParamSchema,
  listBookingsQuerySchema,
  listInquiriesQuerySchema,
  updateBookingStatusSchema,
  updateInquiryStatusSchema,
} from './index.js';

const id = '01900000-0000-7000-8000-000000000000';
const booking = {
  slotId: id,
  partySize: 2,
  customerName: 'Amal',
  customerEmail: ' Amal@Example.com ',
};
const inquiry = { name: 'Amal', email: 'amal@example.com', message: 'Is lunch included?' };

describe('createBookingSchema', () => {
  it('normalises the email and keeps line breaks in notes', () => {
    expect(createBookingSchema.parse({ ...booking, notes: 'one\ntwo' })).toEqual({
      ...booking,
      customerEmail: 'amal@example.com',
      notes: 'one\ntwo',
    });
  });

  it.each([0, 101, 10_000, 1.5, '2'])('rejects a party of %j', (partySize) => {
    expect(createBookingSchema.safeParse({ ...booking, partySize }).success).toBe(false);
  });

  // What the server decides is never taken from the customer.
  it.each(['tenantId', 'status', 'totalCents', 'currency', 'reference'])(
    'rejects the key %s',
    (key) => {
      expect(createBookingSchema.safeParse({ ...booking, [key]: 'x' }).success).toBe(false);
    },
  );

  it('rejects a NUL byte in notes', () => {
    expect(createBookingSchema.safeParse({ ...booking, notes: 'a\u0000' }).success).toBe(false);
  });
});

describe('inquiry schemas', () => {
  it('takes a general or a package inquiry', () => {
    expect(createInquirySchema.parse(inquiry)).toEqual(inquiry);
    expect(createInquirySchema.parse({ ...inquiry, packageSlug: 'safari' }).packageSlug).toBe(
      'safari',
    );
  });

  it.each([
    { ...inquiry, message: 'x'.repeat(2001) },
    { ...inquiry, packageId: id },
    { ...inquiry, status: 'CLOSED' },
  ])('rejects %j', (value) => {
    expect(createInquirySchema.safeParse(value).success).toBe(false);
  });

  it('accepts any known status', () => {
    expect(updateInquiryStatusSchema.parse({ status: 'NEW' })).toEqual({ status: 'NEW' });
    expect(updateInquiryStatusSchema.safeParse({ status: 'DONE' }).success).toBe(false);
  });
});

describe('booking status and lists', () => {
  it('never moves a booking back to pending', () => {
    expect(updateBookingStatusSchema.safeParse({ status: 'PENDING' }).success).toBe(false);
  });

  it('leaves awaiting payment to the payment, never to a person', () => {
    expect(updateBookingStatusSchema.safeParse({ status: 'AWAITING_PAYMENT' }).success).toBe(false);
  });

  it.each([listBookingsQuerySchema, listInquiriesQuerySchema])('pages a list', (schema) => {
    expect(schema.parse({})).toEqual({ limit: 25 });
    expect(schema.parse({ limit: '100', cursor: id })).toEqual({ limit: 100, cursor: id });
    for (const query of [
      { limit: '101' },
      { limit: '0' },
      { limit: 'abc' },
      { cursor: 'x' },
      { status: 'GONE' },
      { tenantId: id },
    ]) {
      expect(schema.safeParse(query).success).toBe(false);
    }
  });
});

describe('the bookings list filters', () => {
  it('takes a day range, a tour and a payment state', () => {
    const query = { from: '2030-01-02', to: '2030-01-02', packageId: id, payment: 'NONE' };

    expect(listBookingsQuerySchema.parse(query)).toEqual({ ...query, limit: 25 });
    expect(listBookingsQuerySchema.parse({ from: '2030-01-02' })).toEqual({
      from: '2030-01-02',
      limit: 25,
    });
  });

  it.each(['OPEN', 'PAID', 'REFUNDED', 'REFUND_FAILED', 'NONE'])('takes the payment state %s', (payment) => {
    expect(listBookingsQuerySchema.safeParse({ payment }).success).toBe(true);
  });

  it.each([
    { from: '2030-01-03', to: '2030-01-02' },
    { from: '2030-02-30' },
    { to: 'x' },
    { from: '2030-1-2' },
    { payment: 'EXPIRED' },
    { payment: 'paid' },
    { packageId: 'not-a-uuid' },
    { slug: 'x' },
  ])('refuses %j', (query) => {
    expect(listBookingsQuerySchema.safeParse(query).success).toBe(false);
  });

  it('knows a real day from one that is not', () => {
    expect(dayParamSchema.safeParse('2030-01-02').success).toBe(true);
    expect(dayParamSchema.safeParse('2030-02-30').success).toBe(false);
  });
});

describe('the questions list filters', () => {
  it('takes a day range and a tour', () => {
    const query = { from: '2030-01-02', to: '2030-01-03', packageId: id };

    expect(listInquiriesQuerySchema.parse(query)).toEqual({ ...query, limit: 25 });
  });

  it.each([
    { from: '2030-01-03', to: '2030-01-02' },
    { from: '2030-02-30' },
    { packageId: 'not-a-uuid' },
    { payment: 'PAID' },
  ])('refuses %j', (query) => {
    expect(listInquiriesQuerySchema.safeParse(query).success).toBe(false);
  });
});

