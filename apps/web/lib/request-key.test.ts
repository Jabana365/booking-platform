import { describe, expect, it } from 'vitest';
import { requestKeys } from './request-key';

describe('requestKeys', () => {
  it('keeps one key until a request has succeeded', () => {
    const keys = requestKeys(() => crypto.randomUUID());
    const first = keys.get('slot-1:2');
    expect(keys.get('slot-1:2')).toBe(first);
    expect(keys.get('slot-2:2')).toBe(first);
    keys.forget();
    expect(keys.get('slot-1:2')).not.toBe(first);
  });

  it('after a visitor was sent to pay, the same request keeps its key', () => {
    const keys = requestKeys(() => crypto.randomUUID());
    const first = keys.get('slot-1:2');
    keys.sentToPay('slot-1:2');
    expect(keys.get('slot-1:2')).toBe(first);
  });

  it('after a visitor was sent to pay, another time or party size is a new request', () => {
    const keys = requestKeys(() => crypto.randomUUID());
    const first = keys.get('slot-1:2');
    keys.sentToPay('slot-1:2');
    expect(keys.get('slot-1:3')).not.toBe(first);
  });

  it('after a visitor was sent to pay, changed details are a new request', () => {
    const keys = requestKeys(() => crypto.randomUUID());
    const first = keys.get('slot-1:2');
    keys.sentToPay('slot-1:2');
    keys.edited();
    expect(keys.get('slot-1:2')).not.toBe(first);
  });

  it('before anyone was sent to pay, edits keep the key, so a lost answer is not booked twice', () => {
    const keys = requestKeys(() => crypto.randomUUID());
    const first = keys.get('slot-1:2');
    keys.edited();
    expect(keys.get('slot-1:3')).toBe(first);
  });
});
