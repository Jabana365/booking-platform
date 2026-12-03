import { describe, expect, it } from 'vitest';
import {
  availabilityQuerySchema,
  listBookingsQuerySchema,
  listDeparturesQuerySchema,
  localDateSchema,
  monthSchema,
  repeatSlotsSchema,
  searchBookingsSchema,
  timeSchema,
} from './index.js';

const ok = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe('calendar values', () => {
  it('accepts a real date in this century and nothing else', () => {
    expect(ok(localDateSchema, '2027-02-28')).toBe(true);
    for (const bad of ['2027-02-29', '2027-2-3', '1999-01-01', '2100-01-01', '2027-01-01T00:00Z']) {
      expect(ok(localDateSchema, bad), bad).toBe(false);
    }
  });

  it('accepts a month of this century', () => {
    expect(ok(monthSchema, '2027-12')).toBe(true);
    for (const bad of ['2027-13', '2027-00', '27-01', '1999-12', '2027-12-01']) {
      expect(ok(monthSchema, bad), bad).toBe(false);
    }
  });

  it('accepts a time of day', () => {
    for (const good of ['00:00', '23:59']) expect(ok(timeSchema, good), good).toBe(true);
    for (const bad of ['24:00', '9:00', '09:60', '09:00:00']) {
      expect(ok(timeSchema, bad), bad).toBe(false);
    }
  });
});

describe('listDeparturesQuerySchema', () => {
  it('shows a week of up to 50 departures unless told otherwise', () => {
    expect(listDeparturesQuerySchema.parse({})).toEqual({ days: 7, limit: 50 });
    expect(listDeparturesQuerySchema.parse({ days: '14', from: '2030-01-01' })).toEqual({
      days: 14,
      from: '2030-01-01',
      limit: 50,
    });
  });

  it.each([{ days: '15' }, { days: '0' }, { limit: '51' }, { tenantId: 'x' }])(
    'rejects %j',
    (query) => {
      expect(ok(listDeparturesQuerySchema, query)).toBe(false);
    },
  );
});

describe('searchBookingsSchema', () => {
  it('trims the text and pages by 25', () => {
    expect(searchBookingsSchema.parse({ q: ' ab ' })).toEqual({ q: 'ab', limit: 25 });
  });

  it.each([
    { q: 'a' },
    { q: 'x'.repeat(101) },
    { q: 'a\u0000b' },
    { q: 'ab\ud800' },
    { q: 'ab', limit: '5' },
    { q: 'ab', tenantId: 'x' },
    {},
  ])('rejects %j', (body) => {
    expect(ok(searchBookingsSchema, body)).toBe(false);
  });
});

describe('repeatSlotsSchema', () => {
  const week = { weekdays: [5], time: '15:00', capacity: 8 };
  const rule = { ...week, from: '2027-03-19', until: '2027-04-09' };

  it('accepts a weekly rule, a single day and a full year', () => {
    expect(repeatSlotsSchema.parse(rule)).toEqual(rule);
    expect(ok(repeatSlotsSchema, { ...rule, until: rule.from })).toBe(true);
    expect(ok(repeatSlotsSchema, { ...rule, from: '2027-01-01', until: '2028-01-02' })).toBe(true);
  });

  it.each([
    { weekdays: [] },
    { weekdays: [1, 1] },
    { weekdays: [0] },
    { weekdays: [8] },
    { until: '2027-03-18' },
    { from: '2027-01-01', until: '2028-01-03' },
    { capacity: 0 },
    { time: '25:00' },
    { tenantId: 'x' },
  ])('rejects %j', (change) => {
    expect(ok(repeatSlotsSchema, { ...rule, ...change })).toBe(false);
  });
});

describe('the other new queries', () => {
  it('keeps only started bookings when asked with the one accepted value', () => {
    expect(listBookingsQuerySchema.parse({ started: 'true' }).started).toBe('true');
    expect(ok(listBookingsQuerySchema, { started: 'false' })).toBe(false);
  });

  it('takes an optional month for availability', () => {
    expect(availabilityQuerySchema.parse({})).toEqual({});
    expect(availabilityQuerySchema.parse({ month: '2027-01' })).toEqual({ month: '2027-01' });
    expect(ok(availabilityQuerySchema, { month: '2027-01', x: '1' })).toBe(false);
  });
});
