import { describe, expect, it } from 'vitest';
import {
  createPackageSchema,
  createSlotSchema,
  instantSchema,
  listSlotsQuerySchema,
  noQuerySchema,
  phoneSchema,
  priceCentsSchema,
  publicPackageParamsSchema,
  tenantSlugParamsSchema,
  textSchema,
  updatePackageSchema,
  updateProfileSchema,
  updateSlotSchema,
} from './index.js';

const pkg = {
  slug: 'desert-safari',
  title: 'Desert safari',
  description: 'Half a day',
  priceCents: 5000,
};

describe('textSchema', () => {
  const text = textSchema(10);

  it('trims and keeps tabs and line breaks', () => {
    expect(text.parse('  a\nb\r\tc ')).toBe('a\nb\r\tc');
  });

  it.each(['a\u0000b', 'a\u001bb', 'a\u0085b', 'a\ud800b', '   ', '', 'x'.repeat(11)])(
    'rejects %j',
    (value) => {
      expect(text.safeParse(value).success).toBe(false);
    },
  );
});

describe('phoneSchema', () => {
  it.each(['+971 50 123 4567', '(050) 123-4567', '12345'])('accepts %j', (value) => {
    expect(phoneSchema.parse(` ${value} `)).toBe(value);
  });

  it.each(['1234', 'call me', '+971\n501234567', '1'.repeat(33)])('rejects %j', (value) => {
    expect(phoneSchema.safeParse(value).success).toBe(false);
  });
});

describe('instantSchema', () => {
  it('reads the offset', () => {
    expect(instantSchema.parse('2030-01-01T10:00:00+04:00').toISOString()).toBe(
      '2030-01-01T06:00:00.000Z',
    );
  });

  it.each(['2030-01-01T10:00:00', '2030-01-01', '2030-13-01T10:00:00Z', 'soon', 0])(
    'rejects %j',
    (value) => {
      expect(instantSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe('package schemas', () => {
  it('defaults a new package to unpublished without a duration', () => {
    expect(createPackageSchema.parse(pkg)).toEqual({
      ...pkg,
      durationMinutes: null,
      isPublished: false,
    });
  });

  it.each(['ask', 'booked'])('keeps %j for a page of the storefront itself', (slug) => {
    expect(createPackageSchema.safeParse({ ...pkg, slug }).success).toBe(false);
    expect(createPackageSchema.parse({ ...pkg, slug: `${slug}-us` }).slug).toBe(`${slug}-us`);
  });

  it('changes only what an update names', () => {
    expect(updatePackageSchema.parse({ title: 'New' })).toEqual({ title: 'New' });
    expect(updatePackageSchema.parse({ durationMinutes: null })).toEqual({ durationMinutes: null });
  });

  it.each([{}, { slug: 'other' }, { tenantId: 'x', title: 'New' }])(
    'rejects the update %j',
    (value) => {
      expect(updatePackageSchema.safeParse(value).success).toBe(false);
    },
  );

  it.each([-1, 1.5, 10_000_001, '500', Number.NaN])('rejects the price %j', (value) => {
    expect(priceCentsSchema.safeParse(value).success).toBe(false);
  });

  it.each([0, 43_201, 1.5])('rejects the duration %j', (durationMinutes) => {
    expect(createPackageSchema.safeParse({ ...pkg, durationMinutes }).success).toBe(false);
  });
});

describe('slot schemas', () => {
  const startsAt = '2030-01-01T10:00:00Z';

  it('needs at least one place on a new slot but allows closing one', () => {
    expect(createSlotSchema.safeParse({ startsAt, capacity: 0 }).success).toBe(false);
    expect(updateSlotSchema.parse({ capacity: 0 })).toEqual({ capacity: 0 });
    expect(updateSlotSchema.safeParse({ capacity: 10_001 }).success).toBe(false);
    expect(updateSlotSchema.safeParse({ capacity: 1, booked: 0 }).success).toBe(false);
  });

  it('limits a slot list', () => {
    expect(listSlotsQuerySchema.parse({})).toEqual({ limit: 100 });
    expect(listSlotsQuerySchema.parse({ limit: '200' }).limit).toBe(200);
    expect(listSlotsQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
    expect(listSlotsQuerySchema.safeParse({ to: startsAt }).success).toBe(false);
  });
});

describe('profile, params and empty query', () => {
  it('lowercases a brand colour and allows clearing it', () => {
    expect(updateProfileSchema.parse({ brandColor: '#A1B2C3' })).toEqual({
      brandColor: '#a1b2c3',
    });
    expect(updateProfileSchema.parse({ brandColor: null })).toEqual({ brandColor: null });
  });

  it.each([
    {},
    { brandColor: 'red' },
    { brandColor: '#fff' },
    { brandColor: 'url(x)' },
    { slug: 'other' },
    { name: 'A', currency: 'EUR' },
  ])('rejects the profile update %j', (value) => {
    expect(updateProfileSchema.safeParse(value).success).toBe(false);
  });

  it('checks public path parameters', () => {
    expect(tenantSlugParamsSchema.safeParse({ tenantSlug: 'Bad Slug' }).success).toBe(false);
    const params = { tenantSlug: 'desert-tours', packageSlug: 'safari' };
    expect(publicPackageParamsSchema.parse(params)).toEqual(params);
  });

  it('accepts no query keys', () => {
    expect(noQuerySchema.parse({})).toEqual({});
    expect(noQuerySchema.safeParse({ tenantId: 'x' }).success).toBe(false);
  });
});
