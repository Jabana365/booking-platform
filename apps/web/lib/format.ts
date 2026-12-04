// Everything a visitor or a business reads: English, with times in the business's own zone.

export function minorUnits(currency: string): number {
  const format = new Intl.NumberFormat('en', { style: 'currency', currency });
  return format.resolvedOptions().maximumFractionDigits ?? 2;
}

export function money(minor: number, currency: string): string {
  const digits = minorUnits(currency);
  const scale = 10 ** digits;
  const shown = minor % scale === 0 ? 0 : digits;
  return new Intl.NumberFormat('en', {
    style: 'currency',
    currency,
    minimumFractionDigits: shown,
    maximumFractionDigits: shown,
  }).format(minor / scale);
}

// What a person typed as a price, in minor units. Whole numbers only are multiplied, so that
// no amount is rounded.
export function parseMoney(text: string, currency: string): number | null {
  const typed = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!typed) return null;
  const [, whole = '', fraction = ''] = typed;
  const digits = minorUnits(currency);
  if (fraction.length > digits) return null;
  const minor = Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, '0') || '0');
  return Number.isSafeInteger(minor) ? minor : null;
}

function parts(instant: Date, zone: string, options: Intl.DateTimeFormatOptions) {
  const format = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: zone });
  const found = format.formatToParts(instant).map(({ type, value }) => [type, value]);
  return Object.fromEntries(found) as Partial<Record<Intl.DateTimeFormatPartTypes, string>>;
}

const day = (instant: Date, zone: string) => {
  const { weekday, day, month } = parts(instant, zone, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  return `${weekday} ${day} ${month}`;
};

export const dayLabel = (iso: string, zone: string) => day(new Date(iso), zone);

// A calendar date (YYYY-MM-DD) belongs to no zone: noon UTC keeps it where it is.
export const dateLabel = (date: string) => day(new Date(`${date}T12:00:00Z`), 'UTC');

export function timeLabel(iso: string, zone: string): string {
  const options = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
  const { hour, minute } = parts(new Date(iso), zone, options);
  return `${hour}:${minute}`;
}

export const whenLabel = (iso: string, zone: string) =>
  `${dayLabel(iso, zone)}, ${timeLabel(iso, zone)}`;

// The date an instant falls on in a zone, as YYYY-MM-DD.
export function localDate(iso: string, zone: string): string {
  const options = { year: 'numeric', month: '2-digit', day: '2-digit' } as const;
  const { year, month, day } = parts(new Date(iso), zone, options);
  return `${year}-${month}-${day}`;
}

export function durationLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (rest > 0) return `${hours} h ${rest} min`;
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

export function zoneLabel(zone: string): string {
  const city = zone.split('/').at(-1);
  return zone.includes('/') && city ? `${city.replaceAll('_', ' ')} time` : zone;
}

export const peopleLabel = (count: number) => (count === 1 ? '1 person' : `${count} people`);
