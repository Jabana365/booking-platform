import { describe, expect, it } from 'vitest';
import {
  bookingFilters,
  bookingRefinements,
  chosenFilter,
  inquiryFilters,
  inquiryRefinements,
  refinementsOf,
  toQuery,
} from './filters';

describe('the filter an address names', () => {
  it.each([
    ['', 'All', {}],
    ['status=PENDING', 'Pending', { status: 'PENDING' }],
    ['status=AWAITING_PAYMENT', 'Awaiting payment', { status: 'AWAITING_PAYMENT' }],
    ['status=CANCELLED&booking=x', 'Cancelled', { status: 'CANCELLED' }],
    ['status=CANCELLED&tour=01900000-0000-7000-8000-000000000000&from=2030-01-02', 'Cancelled', { status: 'CANCELLED' }],
    ['view=to-complete', 'To complete', { status: 'CONFIRMED', started: 'true' }],
    ['view=to-complete&status=PENDING', 'To complete', { status: 'CONFIRMED', started: 'true' }],
    ['status=nonsense', 'All', {}],
    ['view=other', 'All', {}],
  ])('bookings, %j: %s', (address, label, query) => {
    const filter = chosenFilter(bookingFilters, new URLSearchParams(address));

    expect([filter.label, filter.query]).toEqual([label, query]);
  });

  it.each([
    ['status=IN_PROGRESS', 'In progress', { status: 'IN_PROGRESS' }],
    ['status=PENDING', 'All', {}],
  ])('inquiries, %j: %s', (address, label, query) => {
    const filter = chosenFilter(inquiryFilters, new URLSearchParams(address));

    expect([filter.label, filter.query]).toEqual([label, query]);
  });
});

const tour = '01900000-0000-7000-8000-000000000000';
const refined = (address: string, names = bookingRefinements) =>
  refinementsOf(new URLSearchParams(address), names);

describe('the refinements an address names', () => {
  it('keeps a tour, a payment state and a range of days', () => {
    expect(refined(`tour=${tour}&payment=NONE&from=2030-01-02&to=2030-01-09`)).toEqual({
      tour,
      payment: 'NONE',
      from: '2030-01-02',
      to: '2030-01-09',
    });
  });

  it.each([
    ['payment=nonsense', {}],
    ['payment=paid', {}],
    ['payment=EXPIRED', {}],
    ['tour=not-a-uuid', {}],
    ['from=garbage', {}],
    ['to=2030-02-30', {}],
    ['from=2030-01-09&to=2030-01-02', {}],
    ['from=2030-01-09&to=2030-01-02&payment=PAID', { payment: 'PAID' }],
    ['status=CANCELLED&booking=x&view=to-complete', {}],
  ])('drops what is not valid: %j', (address, expected) => {
    expect(refined(address)).toEqual(expected);
  });

  it('ignores what the list does not offer', () => {
    expect(refined(`payment=PAID&tour=${tour}`, inquiryRefinements)).toEqual({ tour });
  });

  it('asks the API for a tour as packageId', () => {
    expect(toQuery({ tour, payment: 'NONE', from: '2030-01-02', to: '2030-01-09' })).toEqual({
      packageId: tour,
      payment: 'NONE',
      from: '2030-01-02',
      to: '2030-01-09',
    });
    expect(toQuery({})).toEqual({});
  });
});

