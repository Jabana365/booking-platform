'use client';

import { idParamsSchema, type BookingDto } from '@booking/shared';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { BookingDetail } from '@/components/dashboard/booking-detail';
import { LoadFailure } from '@/components/load-failure';
import { Loading } from '@/components/loading';
import { card } from '@/components/ui/card';
import { useLoad } from '@/lib/use-request';
import { cn } from '@/lib/utils';

// The booking the address names, if it names one at all.
export function useChosenBooking(): string | null {
  const id = useSearchParams().get('booking');
  return idParamsSchema.safeParse({ id }).success ? id : null;
}

// Beside the list on a wide screen, where it stays in view. Below it on a phone.
export function BookingPanel({ onChanged }: { onChanged: () => void }) {
  const id = useChosenBooking();
  const found = useLoad<{ booking: BookingDto }>(id && `/api/tenant/bookings/${id}`);
  const panel = useRef<HTMLElement>(null);
  const booking = found.data?.booking;
  const shown = booking?.id;
  useEffect(() => {
    if (shown && !matchMedia('(min-width: 1024px)').matches) {
      panel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [shown]);
  return (
    <aside
      ref={panel}
      aria-label="Booking details"
      className={cn(card, 'p-4 lg:sticky lg:top-3 lg:max-h-[calc(100vh-1.5rem)] lg:overflow-y-auto')}
    >
      {id === null ? (
        <p className="text-ink-muted">Choose a booking to see its details.</p>
      ) : found.error ? (
        <LoadFailure error={found.error} retry={found.reload} />
      ) : !booking ? (
        <Loading />
      ) : (
        <BookingDetail
          key={booking.id}
          booking={booking}
          onChanged={() => {
            found.reload();
            onChanged();
          }}
        />
      )}
    </aside>
  );
}
