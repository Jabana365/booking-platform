import { describe, expect, it } from 'vitest';
import { addMonths, byDay, monthGrid } from './calendar';

describe('the month grid', () => {
  it('starts weeks on Monday', () => {
    expect(monthGrid('2026-12')).toEqual({ title: 'December 2026', lead: 1, length: 31 });
    expect(monthGrid('2027-02')).toEqual({ title: 'February 2027', lead: 0, length: 28 });
    expect(monthGrid('2028-02').length).toBe(29);
  });

  it('steps across years', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
  });
});

describe('byDay', () => {
  it("groups slots under the business's own days, in order", () => {
    const slot = (id: string, startsAt: string) => ({ id, startsAt, remaining: 1 });
    const days = byDay(
      [
        slot('a', '2029-12-31T10:00:00.000Z'),
        slot('b', '2029-12-31T10:59:00.000Z'),
        slot('c', '2029-12-31T11:00:00.000Z'),
      ],
      'Pacific/Auckland',
    );

    expect([...days].map(([date, slots]) => [date, slots.map(({ id }) => id)])).toEqual([
      ['2029-12-31', ['a', 'b']],
      ['2030-01-01', ['c']],
    ]);
  });
});
