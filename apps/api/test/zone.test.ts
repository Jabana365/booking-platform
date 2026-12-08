import { describe, expect, it } from 'vitest';
import {
  addDays,
  dayRange,
  dayStart,
  instantAt,
  localDate,
  monthOf,
  monthRange,
  weekdayOf,
} from '../src/modules/slots/zone.js';

const lisbon = 'Europe/Lisbon';
const iso = (date: Date) => date.toISOString();
const hoursBetween = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 3_600_000;

describe('a local time of day', () => {
  it('follows the clocks from winter to summer', () => {
    expect(iso(instantAt('2027-03-26', '15:00', lisbon))).toBe('2027-03-26T15:00:00.000Z');
    expect(iso(instantAt('2027-04-02', '15:00', lisbon))).toBe('2027-04-02T14:00:00.000Z');
  });

  it('moves a skipped time forward and takes a doubled one the first time round', () => {
    expect(iso(instantAt('2027-03-28', '01:30', lisbon))).toBe('2027-03-28T01:30:00.000Z');
    expect(iso(instantAt('2027-10-31', '01:30', lisbon))).toBe('2027-10-31T00:30:00.000Z');
  });
});

describe('a local day', () => {
  it('is 23 or 25 hours long when the clocks change', () => {
    const spring = [dayStart('2027-03-28', lisbon), dayStart('2027-03-29', lisbon)] as const;
    const autumn = [dayStart('2027-10-31', lisbon), dayStart('2027-11-01', lisbon)] as const;

    expect(hoursBetween(...spring)).toBe(23);
    expect(hoursBetween(...autumn)).toBe(25);
  });

  it('starts when the zone says, even where midnight does not exist', () => {
    expect(iso(dayStart('2027-01-01', 'Pacific/Auckland'))).toBe('2026-12-31T11:00:00.000Z');
    expect(iso(dayStart('2027-09-05', 'America/Santiago'))).toBe('2027-09-05T04:00:00.000Z');
  });

  it.each([
    ['Pacific/Auckland', '2027-01-01'],
    ['America/Los_Angeles', '2026-12-31'],
    ['UTC', '2026-12-31'],
  ])('of one instant is, in %s, %s', (zone, date) => {
    expect(localDate(new Date('2026-12-31T23:30:00Z'), zone)).toBe(date);
  });

  it('can be counted from and named by its weekday', () => {
    expect(addDays('2027-02-27', 2)).toBe('2027-03-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    expect(weekdayOf('2027-03-26')).toBe(5);
  });
});

describe('a local month', () => {
  it('runs from its first midnight to the next', () => {
    const { from, to } = monthRange('2026-12', lisbon);

    expect([iso(from), iso(to)]).toEqual([
      '2026-12-01T00:00:00.000Z',
      '2027-01-01T00:00:00.000Z',
    ]);
    expect(monthOf(new Date('2029-12-31T11:00:00Z'), 'Pacific/Auckland')).toBe('2030-01');
  });
});

describe('a range of local days', () => {
  it('runs from the start of the first day to the start of the day after the last', () => {
    const { gte, lt } = dayRange({ from: '2030-01-02', to: '2030-01-02' }, 'Asia/Dubai');

    expect([gte && iso(gte), lt && iso(lt)]).toEqual([
      '2030-01-01T20:00:00.000Z',
      '2030-01-02T20:00:00.000Z',
    ]);
  });

  it('leaves out an end that is not asked for', () => {
    expect(dayRange({}, 'Asia/Dubai')).toEqual({});
    expect(dayRange({ from: '2030-01-02' }, 'UTC')).toEqual({ gte: new Date('2030-01-02T00:00:00Z') });
    expect(dayRange({ to: '2030-01-02' }, 'UTC')).toEqual({ lt: new Date('2030-01-03T00:00:00Z') });
  });

  it('starts where the zone says, even where midnight does not exist', () => {
    expect(dayRange({ from: '2027-09-05' }, 'America/Santiago')).toEqual({
      gte: new Date('2027-09-05T04:00:00Z'),
    });
  });
});
