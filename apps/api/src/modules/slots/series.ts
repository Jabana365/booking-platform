import type { repeatSlotsSchema } from '@booking/shared';
import type { z } from 'zod';
import { addDays, instantAt, weekdayOf } from './zone.js';

// Every instant a weekly rule names, at its time of day in the business's zone.
export function seriesInstants(
  { weekdays, time, from, until }: Omit<z.infer<typeof repeatSlotsSchema>, 'capacity'>,
  zone: string,
): Date[] {
  const wanted = new Set(weekdays);
  const instants: Date[] = [];
  for (let date = from; date <= until; date = addDays(date, 1)) {
    if (wanted.has(weekdayOf(date))) instants.push(instantAt(date, time, zone));
  }
  return instants;
}
