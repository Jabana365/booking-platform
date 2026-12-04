import { describe, expect, it } from 'vitest';
import { profileBody, tenantBody } from './business';

const profile = { name: ' Sample Tours ', contactEmail: 'hello@example.com', brandColor: '' };

describe('profileBody', () => {
  it('sends no colour as none, so that it can be taken away', () => {
    expect(profileBody(profile)).toEqual({
      body: { name: 'Sample Tours', contactEmail: 'hello@example.com', brandColor: null },
    });
  });

  it.each([
    // The API's schema passes over a missing field, which would drop the change without a word.
    [{ name: '  ' }, { name: 'This is required.' }],
    [{ contactEmail: '' }, { contactEmail: 'This is required.' }],
    [
      { contactEmail: 'nobody' },
      { contactEmail: 'Enter an email address such as name@example.com.' },
    ],
    [{ brandColor: 'red' }, { brandColor: 'Must be a colour such as #1a2b3c.' }],
  ])('names what is wrong with %j', (change, errors) => {
    expect(profileBody({ ...profile, ...change })).toEqual({ errors });
  });
});

const business = {
  slug: 'sample-tours',
  name: 'Sample Tours',
  contactEmail: 'hello@example.com',
  timezone: 'Europe/Lisbon',
  currency: 'eur',
  ownerName: 'Sam Owner',
  ownerEmail: 'sam@example.com',
  ownerPassword: ' spaced out words ',
};

describe('tenantBody', () => {
  it('puts the owner under the business, with the password as typed', () => {
    expect(tenantBody(business)).toEqual({
      body: {
        slug: 'sample-tours',
        name: 'Sample Tours',
        contactEmail: 'hello@example.com',
        timezone: 'Europe/Lisbon',
        currency: 'EUR',
        owner: { name: 'Sam Owner', email: 'sam@example.com', password: ' spaced out words ' },
      },
    });
  });

  it("names the owner's fields apart from the business's", () => {
    const result = tenantBody({
      ...business,
      name: '',
      timezone: 'Lisbon',
      ownerName: '',
      ownerPassword: 'short',
    });

    expect(result).toEqual({
      errors: {
        name: 'This is required.',
        timezone: 'Must be a time zone such as Asia/Dubai.',
        ownerName: 'This is required.',
        ownerPassword: 'Use at least 12 characters.',
      },
    });
  });
});
