import { describe, expect, it } from 'vitest';
import { brandStyle } from './brand';

const usual = ':root{--brand:#0b6e75;--on-brand:#ffffff}';

describe('brandStyle', () => {
  it('puts dark text on a pale colour and white on a deep one', () => {
    expect(brandStyle('#f2b705')).toBe(':root{--brand:#f2b705;--on-brand:#101828}');
    expect(brandStyle('#1d4ed8')).toBe(':root{--brand:#1d4ed8;--on-brand:#ffffff}');
    expect(brandStyle('#0B6E75')).toBe(usual);
  });

  it.each([null, '', 'red', '#fff', 'red;}body{display:none', '#0b6e75;}', '#0b6e75\n'])(
    'uses the usual colour for %j',
    (colour) => {
      expect(brandStyle(colour)).toBe(usual);
    },
  );
});
