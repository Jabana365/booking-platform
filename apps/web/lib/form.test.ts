import { changePasswordSchema, createBookingSchema, loginSchema } from '@booking/shared';
import { describe, expect, it } from 'vitest';
import { formBody } from './form';

const slotId = '0192f7a0-0000-7000-8000-000000000000';
const booking = {
  slotId,
  partySize: 2,
  customerName: '  Ada Lovelace ',
  customerEmail: 'ada@example.com',
  customerPhone: '   ',
  notes: '',
};

describe('formBody', () => {
  it('trims what was typed and leaves out empty optional fields', () => {
    expect(formBody(createBookingSchema, booking)).toEqual({
      body: {
        slotId,
        partySize: 2,
        customerName: 'Ada Lovelace',
        customerEmail: 'ada@example.com',
      },
    });
  });

  it('names each wrong field in words a person can act on', () => {
    const wrong = {
      ...booking,
      customerName: ' ',
      customerEmail: 'ada at example',
      customerPhone: 'call me',
      notes: 'x'.repeat(1001),
    };

    expect(formBody(createBookingSchema, wrong)).toEqual({
      errors: {
        customerName: 'This is required.',
        customerEmail: 'Enter an email address such as name@example.com.',
        customerPhone: 'Must be a phone number.',
        notes: 'Use at most 1000 characters.',
      },
    });
  });

  it('never sends a field the API does not know', () => {
    const sent = formBody(createBookingSchema, { ...booking, tenantId: 'other', extra: 'x' });

    expect(Object.keys('body' in sent ? sent.body : {})).not.toContain('tenantId');
    expect(sent).toHaveProperty('body.slotId', slotId);
  });

  it('leaves passwords exactly as typed', () => {
    const sent = formBody(loginSchema, { email: ' a@example.com ', password: '  pass word  ' });

    expect(sent).toEqual({ body: { email: 'a@example.com', password: '  pass word  ' } });
  });

  it('states the length a password lacks, and rules that span fields', () => {
    expect(formBody(changePasswordSchema, { currentPassword: 'a', newPassword: 'short' })).toEqual({
      errors: { newPassword: 'Use at least 12 characters.' },
    });
    const same = 'the same long one';
    expect(formBody(changePasswordSchema, { currentPassword: same, newPassword: same })).toEqual({
      errors: { newPassword: 'Must differ from the current password.' },
    });
  });
});
