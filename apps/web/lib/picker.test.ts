import type { AvailabilityDto } from '@booking/shared';
import { describe, expect, it } from 'vitest';
import { choose, partyMax, withQuery } from './picker';

const slot = (id: string, startsAt: string, remaining: number) => ({ id, startsAt, remaining });

const full = slot('full', '2030-03-05T09:00:00.000Z', 0);
const three = slot('three', '2030-03-07T09:00:00.000Z', 3);
const sold = slot('sold', '2030-03-07T14:00:00.000Z', 0);
const many = slot('many', '2030-03-09T09:00:00.000Z', 250);
const march: AvailabilityDto = {
  month: '2030-03',
  firstMonth: '2030-03',
  lastMonth: '2030-04',
  slots: [full, three, sold, many],
};

const of = (params: Parameters<typeof choose>[2]) => choose(march, 'UTC', params);

describe('choose', () => {
  it('opens on the first day with places, with no time chosen yet', () => {
    expect(of({})).toEqual({ date: '2030-03-07', slot: null, party: 2, lowered: false });
  });

  it('keeps a day that was asked for, even a full one', () => {
    expect(of({ date: '2030-03-05' }).date).toBe('2030-03-05');
    expect(of({ date: '2030-03-09' }).date).toBe('2030-03-09');
  });

  it('falls back when the day asked for has no dates', () => {
    expect(of({ date: '2030-03-06' }).date).toBe('2030-03-07');
    expect(of({ date: 'nonsense' }).date).toBe('2030-03-07');
  });

  it('keeps a chosen time that is on the day and has places', () => {
    expect(of({ date: '2030-03-07', slot: 'three' }).slot).toEqual(three);
  });

  it.each([
    ['gone', { date: '2030-03-07', slot: 'cancelled' }],
    ['on another day', { date: '2030-03-09', slot: 'three' }],
    ['full', { date: '2030-03-07', slot: 'sold' }],
  ])('drops a chosen time that is %s', (_case, params) => {
    expect(of(params).slot).toBeNull();
  });

  it('chooses no day when every date is full or there is none', () => {
    expect(choose({ ...march, slots: [full] }, 'UTC', {}).date).toBeNull();
    expect(choose({ ...march, slots: [] }, 'UTC', { date: '2030-03-07' }).date).toBeNull();
  });

  it.each([
    [undefined, 2],
    ['3', 3],
    ['1', 1],
    ['9', 3],
    ['0', 1],
    ['-3', 2],
    ['2.5', 2],
    ['many', 2],
    ['', 2],
  ])('reads a party of %j beside a time with 3 places as %i', (party, expected) => {
    expect(of({ slot: 'three', ...(party === undefined ? {} : { party }) }).party).toBe(expected);
  });

  it.each([
    ['3 places', 'three', '5', true, 3],
    ['3 places', 'three', '2', false, 2],
    ['3 places', 'three', '3', false, 3],
    ['1 place', 'one', undefined, true, 1],
    ['no time chosen', 'gone', '500', false, 100],
    ['250 places', 'many', '150', false, 100],
  ])('says whether %s lowered the party: %s, wished %j', (_case, id, party, lowered, shown) => {
    const one = slot('one', '2030-03-07T11:00:00.000Z', 1);
    const date = id === 'many' ? '2030-03-09' : '2030-03-07';
    const wish = { date, slot: id, ...(party === undefined ? {} : { party }) };

    const choice = choose({ ...march, slots: [three, one, many] }, 'UTC', wish);

    expect(choice).toMatchObject({ lowered, party: shown });
  });

  it('never allows a party over 100, or over the places left', () => {
    expect(of({ date: '2030-03-09', slot: 'many', party: '900' }).party).toBe(100);
    expect(of({ party: '900' }).party).toBe(100);
    expect(partyMax(null)).toBe(100);
    expect(partyMax(three)).toBe(3);
    expect(partyMax(many)).toBe(100);
  });

  it('counts a time just before midnight as that local day', () => {
    const late = slot('late', '2030-03-07T23:30:00.000Z', 5);
    const auckland = choose({ ...march, slots: [late] }, 'Pacific/Auckland', { slot: 'late' });

    expect(auckland).toMatchObject({ date: '2030-03-08', slot: late });
    expect(choose({ ...march, slots: [late] }, 'UTC', {}).date).toBe('2030-03-07');
  });
});

describe('withQuery', () => {
  it('writes what was chosen into the address and leaves out the rest', () => {
    expect(withQuery('/t/a/b', { month: '2030-03', date: undefined, party: 2 })).toBe(
      '/t/a/b?month=2030-03&party=2',
    );
    expect(withQuery('/t/a/b', { slot: 'a&b=1' })).toBe('/t/a/b?slot=a%26b%3D1');
    expect(withQuery('/t/a/b', { month: undefined })).toBe('/t/a/b');
  });
});
