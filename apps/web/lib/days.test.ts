import type { BookingStatus, DepartureDto, DepartureListDto } from '@booking/shared';
import { describe, expect, it } from 'vitest';
import { allowedActions, completeLater, daySummary, groupDays } from './days';

const departure = (date: string, booked: number): DepartureDto => ({
  date,
  slot: {
    id: `${date}-${booked}`,
    packageId: 'p',
    startsAt: `${date}T09:00:00.000Z`,
    capacity: 12,
    booked,
    packageTitle: 'Walk',
  },
  bookings: [],
});

const list = (departures: DepartureDto[], nextCursor: string | null = null): DepartureListDto => ({
  timezone: 'UTC',
  today: '2026-12-31',
  from: '2026-12-31',
  departures,
  nextCursor,
});

describe('groupDays', () => {
  it('groups departures under their days, naming today and tomorrow', () => {
    const first = departure('2026-12-31', 9);
    const second = departure('2026-12-31', 6);
    const third = departure('2027-01-01', 0);
    const later = departure('2027-01-03', 1);

    const days = groupDays(list([first, second, third, later]));

    expect(days.map(({ title, people }) => [title, people])).toEqual([
      ['Today · Thursday 31 December', 15],
      ['Tomorrow · Friday 1 January', 0],
      ['Sunday 3 January', 1],
    ]);
    expect(days[0]?.departures).toEqual([first, second]);
  });

  it('gives no total for a day that may continue on the next page', () => {
    const days = groupDays(list([departure('2026-12-31', 9), departure('2027-01-01', 4)], 'more'));

    expect(days.map(({ people }) => people)).toEqual([9, null]);
  });

  it('is empty when nothing departs', () => {
    expect(groupDays(list([]))).toEqual([]);
  });
});

describe('daySummary', () => {
  it.each([
    [15, 2, '15 people on 2 departures'],
    [1, 1, '1 person on 1 departure'],
    [0, 1, 'Nobody booked on 1 departure'],
    [null, 3, ''],
  ])('says %s people on %i as %j', (people, departures, words) => {
    expect(daySummary(people, departures)).toBe(words);
  });
});

describe('what may be done with a booking', () => {
  const start = '2026-12-05T15:00:00.000Z';
  const booking = (status: BookingStatus) => ({ status, slot: { startsAt: start } });
  const before = new Date('2026-12-05T14:59:59.000Z');
  const after = new Date(start);

  it.each([
    ['PENDING', ['confirm', 'cancel'], ['confirm', 'cancel']],
    // Only its payment confirms it.
    ['AWAITING_PAYMENT', ['cancel'], ['cancel']],
    ['CONFIRMED', ['cancel'], ['complete', 'cancel']],
    ['CANCELLED', [], []],
    ['COMPLETED', [], []],
  ] as const)('%s: before the start %j, from the start %j', (status, early, started) => {
    expect(allowedActions(booking(status), before)).toEqual(early);
    expect(allowedActions(booking(status), after)).toEqual(started);
  });

  it('offers completion later only for a confirmed booking that has not started', () => {
    expect(completeLater(booking('CONFIRMED'), before)).toBe(true);
    expect(completeLater(booking('CONFIRMED'), after)).toBe(false);
    expect(completeLater(booking('PENDING'), before)).toBe(false);
    expect(completeLater(booking('CANCELLED'), before)).toBe(false);
  });
});
