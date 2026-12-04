import { describe, expect, it } from 'vitest';
import {
  capacityBody,
  priceText,
  seriesBody,
  seriesOutcome,
  slugFrom,
  tourBody,
  weekdayOfDate,
} from './tour';

const typed = {
  title: ' Old town walk ',
  slug: 'old-town-walk',
  description: 'Two hours on foot.',
  price: '35.50',
  duration: '',
  isPublished: false,
};

describe('tourBody', () => {
  it('sends the price in minor units, and no duration as none', () => {
    expect(tourBody(typed, 'EUR', 'new')).toEqual({
      body: {
        slug: 'old-town-walk',
        title: 'Old town walk',
        description: 'Two hours on foot.',
        priceCents: 3550,
        durationMinutes: null,
        isPublished: false,
      },
    });
  });

  it('sends no address and no publishing with an edit', () => {
    const result = tourBody({ ...typed, price: '35', duration: '90' }, 'EUR', 'edit');

    expect(result).toEqual({
      body: {
        title: 'Old town walk',
        description: 'Two hours on foot.',
        priceCents: 3500,
        durationMinutes: 90,
      },
    });
  });

  it.each([
    [{ price: '35,50' }, 'EUR', { price: 'Enter a price such as 35 or 35.50.' }],
    [{ price: '35.5' }, 'JPY', { price: 'Enter a price such as 3500.' }],
    [{ price: ' ' }, 'EUR', { price: 'This is required.' }],
    [{ price: '100000.01' }, 'EUR', { price: 'Enter €100,000 or less.' }],
    [{ duration: 'two hours' }, 'EUR', { duration: 'Enter whole minutes, such as 90.' }],
    [{ duration: '0' }, 'EUR', { duration: 'Enter 1 or more.' }],
    [{ title: '' }, 'EUR', { title: 'This is required.' }],
    [{ slug: 'ask' }, 'EUR', { slug: 'Is used by the booking pages, choose another.' }],
  ])('names what is wrong with %j (%s)', (change, currency, errors) => {
    const base = { ...typed, price: currency === 'JPY' ? '3500' : '35' };

    expect(tourBody({ ...base, ...change }, currency, 'new')).toEqual({ errors });
  });
});

describe('priceText', () => {
  it.each([
    [3500, 'EUR', '35'],
    [3550, 'EUR', '35.50'],
    [5, 'EUR', '0.05'],
    [3500, 'JPY', '3500'],
    [1500, 'KWD', '1.500'],
  ])('shows %i %s as %s, which reads back', (minor, currency, text) => {
    expect(priceText(minor, currency)).toBe(text);
  });
});

describe('slugFrom', () => {
  it.each([
    ['Old Town — walk!', 'old-town-walk'],
    ['  Fête à São João ', 'fete-a-sao-joao'],
    [`${'long '.repeat(12)}`, `${'long-'.repeat(9)}lon`],
    [`${'abc '.repeat(13)}`, `${'abc-'.repeat(11)}abc`],
    ['!!!', ''],
  ])('makes %j into %j', (title, slug) => {
    expect(slugFrom(title)).toBe(slug);
  });
});

describe('weekdayOfDate', () => {
  it.each([
    ['2027-03-26', 5],
    ['2027-03-28', 7],
    ['2027-03-29', 1],
  ])('%s is day %i, counting from Monday', (date, day) => {
    expect(weekdayOfDate(date)).toBe(day);
  });
});

describe('seriesBody', () => {
  const one = { date: '2027-03-26', time: '09:30', capacity: '8' };
  const weekly = {
    from: '2027-03-01',
    until: '2027-03-31',
    weekdays: [1, 5],
    time: '09:30',
    capacity: ' 8 ',
  };

  it('sends a single date as a series of one day', () => {
    expect(seriesBody(one)).toEqual({
      body: {
        weekdays: [5],
        time: '09:30',
        from: '2027-03-26',
        until: '2027-03-26',
        capacity: 8,
      },
    });
  });

  it('sends a weekly series', () => {
    expect(seriesBody(weekly)).toEqual({ body: { ...weekly, capacity: 8 } });
  });

  it.each([
    [{ ...one, date: '' }, { date: 'This is required.' }],
    [{ ...one, capacity: 'many' }, { capacity: 'Enter a whole number.' }],
    [{ ...one, capacity: '0' }, { capacity: 'Enter 1 or more.' }],
    [{ ...weekly, weekdays: [] }, { weekdays: 'Choose at least one day.' }],
    [{ ...weekly, until: '2027-02-01' }, { until: 'Must not be before the first day.' }],
    [
      { ...weekly, until: '2028-04-01' },
      { until: 'Must be at most 366 days after the first day.' },
    ],
  ])('names what is wrong with %j', (values, errors) => {
    expect(seriesBody(values)).toEqual({ errors });
  });
});

describe('capacityBody', () => {
  it.each([
    ['0', { body: { capacity: 0 } }],
    ['12', { body: { capacity: 12 } }],
    ['', { errors: { capacity: 'This is required.' } }],
    ['1.5', { errors: { capacity: 'Enter a whole number.' } }],
    ['10001', { errors: { capacity: 'Enter 10000 or less.' } }],
  ])('reads %j', (text, result) => {
    expect(capacityBody(text)).toEqual(result);
  });
});

describe('seriesOutcome', () => {
  it.each([
    [{ created: 1, skipped: 0 }, true, 'Date added.'],
    [{ created: 0, skipped: 1 }, true, 'That time already has a date, or has passed.'],
    [{ created: 1, skipped: 0 }, false, '1 date added.'],
    [{ created: 4, skipped: 2 }, false, '4 dates added. 2 skipped: already there, or passed.'],
    [{ created: 0, skipped: 5 }, false, 'No dates added: they are already there, or have passed.'],
  ])('says %j', (series, single, words) => {
    expect(seriesOutcome(series, single)).toBe(words);
  });
});
