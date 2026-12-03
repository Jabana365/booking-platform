import {
  createPackageSchema,
  repeatSlotsSchema,
  updatePackageSchema,
  updateSlotSchema,
  type SeriesResultDto,
} from '@booking/shared';
import { formBody, type Errors } from './form';
import { minorUnits, money, parseMoney } from './format';

type Result = { body: Record<string, unknown> } | { errors: Errors };

const SLUG_LENGTH = 48;

export const slugFrom = (title: string) =>
  title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, SLUG_LENGTH)
    .replace(/-$/, '');

export function priceText(minor: number, currency: string): string {
  const digits = minorUnits(currency);
  const scale = 10 ** digits;
  return (minor / scale).toFixed(minor % scale === 0 ? 0 : digits);
}

// Text from a number field: nothing, a whole number, or something that is neither.
function whole(text: string): number | undefined | null {
  const typed = text.trim();
  if (typed === '') return undefined;
  return /^\d+$/.test(typed) ? Number(typed) : null;
}

export interface TourValues {
  title: string;
  slug: string;
  description: string;
  price: string;
  duration: string;
  isPublished: boolean;
}

const MAX_PRICE = 10_000_000;

export function tourBody(values: TourValues, currency: string, kind: 'new' | 'edit'): Result {
  const price = parseMoney(values.price, currency);
  const duration = whole(values.duration);
  const own: Errors = {};
  if (values.price.trim() === '') own.price = 'This is required.';
  else if (price === null) {
    const example = minorUnits(currency) === 0 ? '3500' : '35 or 35.50';
    own.price = `Enter a price such as ${example}.`;
  } else if (price > MAX_PRICE) own.price = `Enter ${money(MAX_PRICE, currency)} or less.`;
  if (duration === null) own.duration = 'Enter whole minutes, such as 90.';

  const schema = kind === 'new' ? createPackageSchema : updatePackageSchema;
  const checked = formBody(schema, {
    slug: values.slug,
    title: values.title,
    description: values.description,
    priceCents: price ?? 0,
    durationMinutes: duration ?? null,
    // An edit leaves publishing to its own button.
    isPublished: kind === 'new' ? values.isPublished : undefined,
  });
  const { priceCents, durationMinutes, ...errors }: Errors =
    'errors' in checked ? checked.errors : {};
  if (durationMinutes) own.duration ??= durationMinutes;
  if (priceCents) own.price ??= priceCents;
  const all = { ...errors, ...own };
  return Object.keys(all).length > 0 || 'errors' in checked ? { errors: all } : checked;
}

export const weekdayOfDate = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay() || 7;

export type SeriesValues = { time: string; capacity: string } & (
  | { date: string }
  | { from: string; until: string; weekdays: number[] }
);

// A single date is a series of one day, so that the business's zone is only ever worked out
// where it is known: in the API.
export function seriesBody(values: SeriesValues): Result {
  const single = 'date' in values;
  const capacity = whole(values.capacity);
  const days = single
    ? {
        from: values.date,
        until: values.date,
        weekdays: values.date ? [weekdayOfDate(values.date)] : [],
      }
    : { from: values.from, until: values.until, weekdays: values.weekdays };
  const checked = formBody(repeatSlotsSchema, {
    ...days,
    time: values.time,
    capacity: capacity === null ? 1 : capacity,
  });
  const errors: Errors = 'errors' in checked ? checked.errors : {};
  if (capacity === null) errors.capacity = 'Enter a whole number.';
  if (!single && days.weekdays.length === 0) errors.weekdays = 'Choose at least one day.';
  if (errors.until) errors.until = errors.until.replace(/\bfrom\b/, 'the first day');
  if (single && !values.date) {
    delete errors.from;
    delete errors.until;
    delete errors.weekdays;
    errors.date = 'This is required.';
  }
  return Object.keys(errors).length > 0 || 'errors' in checked ? { errors } : checked;
}

export function capacityBody(text: string): Result {
  const capacity = whole(text);
  if (capacity === null) return { errors: { capacity: 'Enter a whole number.' } };
  return formBody(updateSlotSchema, { capacity });
}

export function seriesOutcome({ created, skipped }: SeriesResultDto, single: boolean): string {
  if (single) return created > 0 ? 'Date added.' : 'That time already has a date, or has passed.';
  if (created === 0) return 'No dates added: they are already there, or have passed.';
  const added = `${created} ${created === 1 ? 'date' : 'dates'} added.`;
  return skipped > 0 ? `${added} ${skipped} skipped: already there, or passed.` : added;
}
