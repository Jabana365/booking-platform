'use client';

import type { BookingConfirmationDto } from '@booking/shared';
import Link from 'next/link';
import { useSyncExternalStore } from 'react';
import { Message } from '@/components/message';
import { buttonVariants } from '@/components/ui/button';
import { money, peopleLabel, whenLabel, zoneLabel } from '@/lib/format';

// Holds no personal details: only what the business sent back about the request.
export const confirmationKey = (tenantSlug: string) => `booking:${tenantSlug}`;

const never = () => () => undefined;

export function Confirmation({
  tenantSlug,
  business,
  zone,
}: {
  tenantSlug: string;
  business: string;
  zone: string;
}) {
  // undefined while the page is rendered on the server, which cannot see the browser's storage.
  const stored = useSyncExternalStore(
    never,
    () => sessionStorage.getItem(confirmationKey(tenantSlug)),
    () => undefined,
  );
  if (stored === undefined) {
    return (
      <p role="status" className="py-10 text-center text-ink-muted">
        Loading…
      </p>
    );
  }
  const home = (
    <Link href={`/t/${tenantSlug}`} className={buttonVariants({ variant: 'outline' })}>
      See all tours
    </Link>
  );
  if (stored === null) {
    return (
      <Message title="Nothing to show here">
        <p className="text-ink-muted">This browser holds no booking request to show.</p>
        {home}
      </Message>
    );
  }
  const booking = JSON.parse(stored) as BookingConfirmationDto;
  return (
    <Message title="Booking request received">
      <p>{business} still has to confirm it. Keep this reference:</p>
      <p className="rounded-control bg-page px-4 py-2 font-display text-2xl font-bold tracking-wider">
        {booking.reference}
      </p>
      <div>
        <p className="font-semibold">{booking.packageTitle}</p>
        <p>
          {whenLabel(booking.startsAt, zone)} ({zoneLabel(zone)})
        </p>
        <p>
          {peopleLabel(booking.partySize)} · {money(booking.totalCents, booking.currency)}
        </p>
      </div>
      {home}
    </Message>
  );
}
