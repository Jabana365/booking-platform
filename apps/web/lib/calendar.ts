import type { PublicSlotDto } from '@booking/shared';
import { localDate } from './format';

const firstOf = (month: string) => new Date(`${month}-01T00:00:00Z`);

// What a month looks like on a calendar whose weeks start on Monday.
export function monthGrid(month: string): { title: string; lead: number; length: number } {
  const first = firstOf(month);
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
  const title = new Intl.DateTimeFormat('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(first);
  return { title, lead: (first.getUTCDay() + 6) % 7, length: last.getUTCDate() };
}

export function addMonths(month: string, count: number): string {
  const date = firstOf(month);
  date.setUTCMonth(date.getUTCMonth() + count);
  return date.toISOString().slice(0, 7);
}

// Slots under the date each falls on in the business's zone, keeping their order.
export function byDay(slots: PublicSlotDto[], zone: string): Map<string, PublicSlotDto[]> {
  return Map.groupBy(slots, (slot) => localDate(slot.startsAt, zone));
}
