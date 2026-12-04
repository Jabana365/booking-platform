const USUAL = '#0b6e75';
const DARK_TEXT = '#101828';
const LIGHT_TEXT = '#ffffff';

// WCAG relative luminance of a #rrggbb colour.
function luminance(colour: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => {
    const channel = parseInt(colour.slice(at, at + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

// A business's colour and the text that reads on it. It ends up in style sheets, so nothing but a
// plain colour may pass.
export function brandColours(colour: string | null): { brand: string; onBrand: string } {
  const given = colour?.toLowerCase() ?? '';
  const brand = /^#[0-9a-f]{6}$/.test(given) ? given : USUAL;
  return { brand, onBrand: luminance(brand) > 0.18 ? DARK_TEXT : LIGHT_TEXT };
}

export function brandStyle(colour: string | null): string {
  const { brand, onBrand } = brandColours(colour);
  return `:root{--brand:${brand};--on-brand:${onBrand}}`;
}
