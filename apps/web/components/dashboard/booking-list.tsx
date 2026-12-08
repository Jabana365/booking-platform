'use client';

import { searchBookingsSchema, type BookingDto } from '@booking/shared';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useState, type FormEvent } from 'react';
import { customer } from '@/components/dashboard/booking-detail';
import { BookingPanel, useChosenBooking } from '@/components/dashboard/booking-panel';
import { FilterBar } from '@/components/dashboard/filter-bar';
import { Filters } from '@/components/dashboard/filters';
import { useSession } from '@/components/dashboard/session';
import { bookingStatus, StatusBadge } from '@/components/dashboard/status-badge';
import { Field, useFocusOnError } from '@/components/field';
import { LoadFailure } from '@/components/load-failure';
import { Loading } from '@/components/loading';
import { Button } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { bookingFilters, bookingRefinements, chosenFilter, toQuery } from '@/lib/filters';
import { formBody, type Errors } from '@/lib/form';
import { money, peopleLabel, whenLabel, zoneLabel } from '@/lib/format';
import { withQuery } from '@/lib/picker';
import { useRefinements } from '@/lib/use-refinements';
import { useRequest } from '@/lib/use-request';
import { usePages } from '@/lib/use-pages';
import { cn } from '@/lib/utils';

interface BookingPage {
  bookings: BookingDto[];
  nextCursor: string | null;
}

export function BookingList() {
  const { tenant } = useSession();
  const request = useRequest();
  const filter = chosenFilter(bookingFilters, useSearchParams());
  const refinements = useRefinements(bookingRefinements);
  const chosen = useChosenBooking();
  const [text, setText] = useState('');
  // Kept out of the address: it is often a customer's name or email.
  const [search, setSearch] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const form = useFocusOnError(errors);

  const read = useCallback(
    (cursor: string | null) => {
      const from = cursor ?? undefined;
      return search
        ? request<BookingPage>('POST', '/api/tenant/bookings/search', { q: search, cursor: from })
        : request<BookingPage>(
            'GET',
            withQuery('/api/tenant/bookings', {
              ...filter.query,
              ...toQuery(refinements),
              cursor: from,
            }),
          );
    },
    [request, search, filter, refinements],
  );
  const list = usePages(read);
  const rows = list.pages?.flatMap((page) => page.bookings);

  function clear() {
    setText('');
    setSearch('');
    setErrors({});
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (text.trim() === '') return clear();
    const checked = formBody(searchBookingsSchema, { q: text });
    if ('errors' in checked) return setErrors(checked.errors);
    setErrors({});
    if (text.trim() === search) list.reload();
    else setSearch(text.trim());
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-2xl font-bold">Bookings</h1>
        <p className="text-sm text-ink-muted">Newest first · {zoneLabel(tenant.timezone)}</p>
      </div>
      <form ref={form} onSubmit={submit} noValidate className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 grow basis-56 sm:max-w-md">
          <Field label="Search by reference, name or email" error={errors.q}>
            {(control) => (
              <Input
                {...control}
                type="search"
                maxLength={100}
                autoComplete="off"
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            )}
          </Field>
        </div>
        <Button type="submit">Search</Button>
        {search && (
          <Button variant="outline" onClick={clear}>
            Clear search
          </Button>
        )}
      </form>
      <Filters
        path="/dashboard/bookings"
        filters={bookingFilters}
        chosen={search ? null : filter}
        keep={refinements}
        onPick={clear}
      />
      {/* A search looks through every booking, so the bar would say what it does not do. */}
      {!search && <FilterBar path="/dashboard/bookings" kind="bookings" />}
      <div className="grid items-start gap-5 lg:grid-cols-[1fr_22rem]">
        <div className="flex min-w-0 flex-col gap-3">
          {search && <h2 className="font-semibold">Results for “{search}”</h2>}
          {list.error ? <LoadFailure error={list.error} retry={list.reload} /> : null}
          {!rows && !list.error && <Loading />}
          {rows?.length === 0 && (
            <p className="text-ink-muted">
              {search
                ? 'No bookings match.'
                : Object.keys(refinements).length > 0
                  ? 'No bookings match these filters.'
                  : filter.label === 'All'
                    ? 'No bookings yet.'
                    : 'No bookings with this status.'}
            </p>
          )}
          {rows && rows.length > 0 && (
            <ul className={cn(card, 'overflow-hidden')}>
              {rows.map((booking) => (
                <li key={booking.id} className="border-t border-line-soft first:border-t-0">
                  <Link
                    href={withQuery('/dashboard/bookings', {
                      ...refinements,
                      ...filter.address,
                      booking: booking.id,
                    })}
                    scroll={false}
                    aria-current={booking.id === chosen ? 'true' : undefined}
                    className={cn(
                      'flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3',
                      'sm:grid sm:grid-cols-[7rem_1fr_1fr_5.5rem_5rem]',
                      booking.id === chosen ? 'bg-line' : 'hover:bg-page',
                    )}
                  >
                    <span>
                      <StatusBadge {...bookingStatus[booking.status]} />
                    </span>
                    <span className="flex min-w-0 grow basis-40 flex-col">
                      <strong>{customer(booking)}</strong>
                      <span className="text-sm tracking-wider text-ink-muted">
                        {booking.reference}
                      </span>
                    </span>
                    <span className="flex min-w-0 basis-full flex-col">
                      <span>{booking.slot.packageTitle}</span>
                      <span className="text-sm text-ink-muted">
                        {whenLabel(booking.slot.startsAt, tenant.timezone)}
                      </span>
                    </span>
                    <span>{peopleLabel(booking.partySize)}</span>
                    <span className="sm:text-right">
                      {money(booking.totalCents, booking.currency)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {list.hasMore && (
            <Button variant="outline" disabled={list.busy} onClick={list.more}>
              Show older bookings
            </Button>
          )}
        </div>
        <BookingPanel onChanged={list.reload} />
      </div>
    </div>
  );
}
