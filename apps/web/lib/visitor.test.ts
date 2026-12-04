import { describe, expect, it } from 'vitest';
import { visitorAddress } from './visitor';

describe('visitorAddress', () => {
  it.each([null, '', 'x', '203.0.113.7:80', '203.0.113.7, unknown', '203.0.113.7,'])(
    'finds none in %j',
    (header) => {
      expect(visitorAddress(header)).toBeUndefined();
    },
  );

  it.each(['203.0.113.7', '2001:db8::1'])('takes %s', (header) => {
    expect(visitorAddress(header)).toBe(header);
  });

  // Only the last entry was written by the proxy in front of us; the rest is the caller's word.
  it('takes the last of several', () => {
    expect(visitorAddress('10.0.0.1, 203.0.113.7')).toBe('203.0.113.7');
  });
});
