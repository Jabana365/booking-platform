import { z } from 'zod';
import type { BookingDto } from './bookings.js';
import type { PublicSlotDto, SlotDto } from './catalog.js';

// Days and months are those of a business's own calendar. The century keeps date sums in range.
export const localDateSchema = z.iso.date().regex(/^20/, 'must be a date from 2000 to 2099');
export const monthSchema = z
  .string()
  .regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'must be a month such as 2027-01');
export const timeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time such as 09:30');

const wholeNumber = (max: number, fallback: number) =>
  z.coerce.number().int().min(1).max(max).default(fallback);

export const listDeparturesQuerySchema = z.strictObject({
  from: localDateSchema.optional(),
  days: wholeNumber(14, 7),
  cursor: z.uuid().optional(),
  limit: wholeNumber(50, 50),
});

// Sent in a body: a customer's name or email in an address would end up in logs.
export const searchBookingsSchema = z.strictObject({
  q: z
    .string()
    .trim()
    .min(2)
    .max(100)
    .regex(/^[^\p{Cc}\p{Cs}]*$/u, 'must not contain control characters'),
  cursor: z.uuid().optional(),
  limit: z.int().min(1).max(100).default(25),
});

const MAX_SERIES_DAYS = 366;
const daysBetween = (from: string, until: string) =>
  (Date.parse(until) - Date.parse(from)) / 86_400_000;

export const repeatSlotsSchema = z
  .strictObject({
    // 1 is Monday.
    weekdays: z
      .array(z.int().min(1).max(7))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length, 'must not repeat a day'),
    time: timeSchema,
    from: localDateSchema,
    until: localDateSchema,
    capacity: z.int().min(1).max(10_000),
  })
  .refine(({ from, until }) => until >= from, {
    path: ['until'],
    message: 'must not be before from',
  })
  .refine(({ from, until }) => daysBetween(from, until) <= MAX_SERIES_DAYS, {
    path: ['until'],
    message: `must be at most ${MAX_SERIES_DAYS} days after from`,
  });

export const availabilityQuerySchema = z.strictObject({ month: monthSchema.optional() });

export interface DepartureDto {
  date: string;
  slot: SlotDto & { packageTitle: string };
  bookings: BookingDto[];
}

export interface DepartureListDto {
  timezone: string;
  today: string;
  from: string;
  departures: DepartureDto[];
  nextCursor: string | null;
}

export interface BookingCountsDto {
  pending: number;
  toComplete: number;
}

export interface SeriesResultDto {
  created: number;
  skipped: number;
}

export interface AvailabilityDto {
  month: string;
  firstMonth: string | null;
  lastMonth: string | null;
  slots: PublicSlotDto[];
}
