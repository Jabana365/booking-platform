import { describe, expect, it } from 'vitest';
import { bookingFilters, chosenFilter, inquiryFilters } from './filters';

describe('the filter an address names', () => {
  it.each([
    ['', 'All', {}],
    ['status=PENDING', 'Pending', { status: 'PENDING' }],
    ['status=AWAITING_PAYMENT', 'Awaiting payment', { status: 'AWAITING_PAYMENT' }],
    ['status=CANCELLED&booking=x', 'Cancelled', { status: 'CANCELLED' }],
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
