import type { BookingDto, DepartureDto, DepartureListDto } from '@booking/shared';
import { dateLabel, peopleLabel } from './format';

export interface Day {
  date: string;
  title: string;
  // Unknown while some of the day's departures may still be to come.
  people: number | null;
  departures: DepartureDto[];
}

function nextDate(date: string): string {
  const noon = new Date(`${date}T12:00:00Z`);
  noon.setUTCDate(noon.getUTCDate() + 1);
  return noon.toISOString().slice(0, 10);
}

export function groupDays({ today, departures, nextCursor }: DepartureListDto): Day[] {
  const tomorrow = nextDate(today);
  const days = [...Map.groupBy(departures, ({ date }) => date)];
  return days.map(([date, departures], index) => {
    const near = date === today ? 'Today · ' : date === tomorrow ? 'Tomorrow · ' : '';
    const cut = nextCursor !== null && index === days.length - 1;
    const people = departures.reduce((sum, { slot }) => sum + slot.booked, 0);
    return { date, title: near + dateLabel(date), people: cut ? null : people, departures };
  });
}

export function daySummary(people: number | null, departures: number): string {
  if (people === null) return '';
  const on = `on ${departures} ${departures === 1 ? 'departure' : 'departures'}`;
  return people === 0 ? `Nobody booked ${on}` : `${peopleLabel(people)} ${on}`;
}

export type Action = 'confirm' | 'complete' | 'cancel';
type Booked = Pick<BookingDto, 'status'> & { slot: Pick<BookingDto['slot'], 'startsAt'> };

const started = (booking: Booked, now: Date) => new Date(booking.slot.startsAt) <= now;

// The API's own rules, so that nothing is offered that it would refuse.
export function allowedActions(booking: Booked, now: Date): Action[] {
  if (booking.status === 'PENDING') return ['confirm', 'cancel'];
  // Only its payment confirms it.
  if (booking.status === 'AWAITING_PAYMENT') return ['cancel'];
  if (booking.status !== 'CONFIRMED') return [];
  return started(booking, now) ? ['complete', 'cancel'] : ['cancel'];
}

export const completeLater = (booking: Booked, now: Date) =>
  booking.status === 'CONFIRMED' && !started(booking, now);
