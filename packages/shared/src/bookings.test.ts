import { describe, expect, it } from 'vitest';
import {
  createBookingSchema,
  createInquirySchema,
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
