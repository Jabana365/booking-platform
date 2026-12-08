/// <reference lib="esnext.temporal" />
// The one place that reckons days in a business's time zone. `zone` is the stored IANA name or UTC,
// dates are YYYY-MM-DD and months YYYY-MM in that zone's calendar.

const toDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

const inZone = (instant: Date, zone: string) =>
  Temporal.Instant.fromEpochMilliseconds(instant.getTime()).toZonedDateTimeISO(zone);

export function localDate(instant: Date, zone: string): string {
  return inZone(instant, zone).toPlainDate().toString();
}

export function monthOf(instant: Date, zone: string): string {
  return inZone(instant, zone).toPlainDate().toPlainYearMonth().toString();
}

export function addDays(date: string, days: number): string {
  return Temporal.PlainDate.from(date).add({ days }).toString();
}

// 1 is Monday.
export function weekdayOf(date: string): number {
  return Temporal.PlainDate.from(date).dayOfWeek;
}

// Midnight, or the first moment of the day where the clocks skip midnight.
export function dayStart(date: string, zone: string): Date {
  return toDate(Temporal.PlainDate.from(date).toZonedDateTime(zone).toInstant());
}

// The instants of a range of days, both ends included: from the start of `from`'s day to the start
// of the day after `to`. An end that is not asked for is left out.
export function dayRange(
  { from, to }: { from?: string | undefined; to?: string | undefined },
  zone: string,
): { gte?: Date; lt?: Date } {
  return {
    ...(from !== undefined && { gte: dayStart(from, zone) }),
    ...(to !== undefined && { lt: dayStart(addDays(to, 1), zone) }),
  };
}

// `to` is the start of the next month, and not part of this one.
export function monthRange(month: string, zone: string): { from: Date; to: Date } {
  const first = Temporal.PlainYearMonth.from(month).toPlainDate({ day: 1 });
  return {
    from: dayStart(first.toString(), zone),
    to: dayStart(first.add({ months: 1 }).toString(), zone),
  };
}

// A time the clocks skip moves forward by the gap; of a time that happens twice, the first is meant.
export function instantAt(date: string, time: string, zone: string): Date {
  const local = Temporal.PlainDateTime.from(`${date}T${time}`);
  return toDate(local.toZonedDateTime(zone, { disambiguation: 'compatible' }).toInstant());
}
