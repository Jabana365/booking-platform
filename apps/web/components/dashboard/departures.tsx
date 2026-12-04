'use client';

import type { BookingCountsDto, DepartureDto, DepartureListDto } from '@booking/shared';
import Link from 'next/link';
import { useCallback } from 'react';
import { customer } from '@/components/dashboard/booking-detail';
import { BookingPanel, useChosenBooking } from '@/components/dashboard/booking-panel';
import { useSession } from '@/components/dashboard/session';
import { bookingStatus, StatusBadge } from '@/components/dashboard/status-badge';
import { LoadFailure } from '@/components/load-failure';
import { Loading } from '@/components/loading';
import { Button, buttonVariants } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { daySummary, groupDays } from '@/lib/days';
import { peopleLabel, timeLabel, zoneLabel } from '@/lib/format';
import { withQuery } from '@/lib/picker';
import { useLoad, useRequest } from '@/lib/use-request';
import { usePages } from '@/lib/use-pages';
import { cn } from '@/lib/utils';

function Departure({
  departure: { slot, bookings },
  zone,
  chosen,
}: {
  departure: DepartureDto;
  zone: string;
  chosen: string | null;
}) {
  const full = slot.capacity === 0 ? 1 : slot.booked / slot.capacity;
  return (
    <li className={cn(card, 'overflow-hidden')}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 bg-page px-4 py-2.5">
        <strong className="font-display text-xl">{timeLabel(slot.startsAt, zone)}</strong>
        <strong className="min-w-0 grow basis-40">{slot.packageTitle}</strong>
        <span className="text-sm text-ink-muted">
          {slot.booked} booked of {slot.capacity}
        </span>
        <span aria-hidden className="h-2 w-28 overflow-hidden rounded-full bg-line">
          <span className="block h-2 bg-brand" style={{ width: `${Math.min(full, 1) * 100}%` }} />
        </span>
      </div>
      {bookings.length === 0 ? (
        <p className="border-t border-line-soft px-4 py-3 text-ink-muted">No bookings yet.</p>
      ) : (
        <ul>
          {bookings.map((booking) => (
            <li key={booking.id} className="border-t border-line-soft">
              <Link
                href={withQuery('/dashboard', { booking: booking.id })}
                scroll={false}
                aria-current={booking.id === chosen ? 'true' : undefined}
                className={cn(
                  'flex min-h-12 flex-wrap items-center gap-x-3.5 gap-y-1 px-4 py-2',
                  booking.id === chosen ? 'bg-line' : 'hover:bg-page',
                )}
              >
                <span className="w-24">
                  <StatusBadge {...bookingStatus[booking.status]} />
                </span>
                <span className="flex min-w-0 grow basis-40 flex-col">
                  <strong>{customer(booking)}</strong>
                  {booking.notes && (
                    <span className="text-sm text-ink-muted">Note: {booking.notes}</span>
                  )}
                </span>
                <span className="w-20">{peopleLabel(booking.partySize)}</span>
                <span className="w-36 text-sm text-ink-muted">{booking.customerPhone}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function Departures() {
  const { tenant } = useSession();
  const request = useRequest();
  const chosen = useChosenBooking();
  const counts = useLoad<{ counts: BookingCountsDto }>('/api/tenant/booking-counts');
  const read = useCallback(
    (cursor: string | null) =>
      request<DepartureListDto>(
        'GET',
        withQuery('/api/tenant/departures', { cursor: cursor ?? undefined }),
      ),
    [request],
  );
  const list = usePages(read);
  const first = list.pages?.[0];
  const days = first
    ? groupDays({
        ...first,
        departures: list.pages?.flatMap((page) => page.departures) ?? [],
        nextCursor: list.pages?.at(-1)?.nextCursor ?? null,
      })
    : [];
  const waiting = counts.data?.counts;
  const shortcut = buttonVariants({ variant: 'outline' });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Today and upcoming</h1>
          <p className="text-sm text-ink-muted">The next 7 days · {zoneLabel(tenant.timezone)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {waiting && waiting.pending > 0 && (
            <Link href="/dashboard/bookings?status=PENDING" className={shortcut}>
              {waiting.pending} {waiting.pending === 1 ? 'booking' : 'bookings'} to confirm
            </Link>
          )}
          {waiting && waiting.toComplete > 0 && (
            <Link href="/dashboard/bookings?view=to-complete" className={shortcut}>
              {waiting.toComplete} past {waiting.toComplete === 1 ? 'booking' : 'bookings'} to
              complete
            </Link>
          )}
        </div>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-[1fr_22rem]">
        <div className="flex min-w-0 flex-col gap-5">
          {list.error ? <LoadFailure error={list.error} retry={list.reload} /> : null}
          {!first && !list.error && <Loading />}
          {first && days.length === 0 && (
            <p className="text-ink-muted">
              Nothing departs in the next 7 days. Add dates under Tours and dates.
            </p>
          )}
          {days.map((day) => (
            <section key={day.date} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-lg font-bold">{day.title}</h2>
                <span className="text-sm text-ink-muted">
                  {daySummary(day.people, day.departures.length)}
                </span>
              </div>
              <ul className="flex flex-col gap-2">
                {day.departures.map((departure) => (
                  <Departure
                    key={departure.slot.id}
                    departure={departure}
                    zone={tenant.timezone}
                    chosen={chosen}
                  />
                ))}
              </ul>
            </section>
          ))}
          {list.hasMore && (
            <Button variant="outline" disabled={list.busy} onClick={list.more}>
              Show more departures
            </Button>
          )}
          {first && <p className="text-sm text-ink-muted">Later dates are under Tours and dates.</p>}
        </div>
        <BookingPanel
          onChanged={() => {
            list.reload();
            counts.reload();
          }}
        />
      </div>
    </div>
  );
}
