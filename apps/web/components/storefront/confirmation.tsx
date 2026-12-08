'use client';

import type { BookingConfirmationDto, BookingStatus, PaymentStateDto } from '@booking/shared';
import Link from '@/components/storefront/link';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Loading } from '@/components/loading';
import { Message } from '@/components/message';
import { buttonVariants } from '@/components/ui/button';
import { api } from '@/lib/api/browser';
import { money, peopleLabel, whenLabel, zoneLabel } from '@/lib/format';
import { waitingFor } from '@/lib/payments';

// Holds no personal details: only what the business sent back about the request.
export const confirmationKey = (tenantSlug: string) => `booking:${tenantSlug}`;

const never = () => () => undefined;

const ASK_EVERY_MS = 2000;
const ASK_FOR_MS = 60_000;

// What became of the booking whose payment the visitor went to make: asked until it is no longer
// waiting, for up to a minute. 'unknown' once that minute is up.
function usePaymentOutcome(tenantSlug: string, sessionId: string | null, asking: boolean) {
  const [outcome, setOutcome] = useState<BookingStatus | 'unknown'>(asking ? 'AWAITING_PAYMENT' : 'unknown');
  useEffect(() => {
    if (!asking || sessionId === null) return;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    async function ask() {
      try {
        const url = `/api/t/${tenantSlug}/checkout/${sessionId}`;
        const { payment } = await api<{ payment: PaymentStateDto }>('GET', url);
        if (stopped) return;
        if (payment.status !== 'AWAITING_PAYMENT') return setOutcome(payment.status);
      } catch {
        // Asked again below; a page that cannot reach the service says so once the minute is up.
      }
      if (stopped) return;
      if (Date.now() - started >= ASK_FOR_MS) return setOutcome('unknown');
      timer = setTimeout(() => void ask(), ASK_EVERY_MS);
    }
    void ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [tenantSlug, sessionId, asking]);
  return outcome;
}

function Details({ booking, zone }: { booking: BookingConfirmationDto; zone: string }) {
  return (
    <div>
      <p className="font-semibold">{booking.packageTitle}</p>
      <p>
        {whenLabel(booking.startsAt, zone)} ({zoneLabel(zone)})
      </p>
      <p>
        {peopleLabel(booking.partySize)} · {money(booking.totalCents, booking.currency)}
      </p>
    </div>
  );
}

const Reference = ({ children }: { children: ReactNode }) => (
  <p className="rounded-control bg-page px-4 py-2 font-display text-2xl font-bold tracking-wider">
    {children}
  </p>
);

function Paying({
  tenantSlug,
  business,
  zone,
  booking,
  paid,
  home,
}: {
  tenantSlug: string;
  business: string;
  zone: string;
  booking: BookingConfirmationDto & { payment: NonNullable<BookingConfirmationDto['payment']> };
  paid: boolean;
  home: ReactNode;
}) {
  const outcome = usePaymentOutcome(tenantSlug, booking.payment.sessionId, paid);
  const [now] = useState(() => new Date());
  if (outcome === 'CONFIRMED' || outcome === 'COMPLETED') {
    return (
      <Message title="Booking confirmed">
        <p>{business} has your payment. Keep this reference:</p>
        <Reference>{booking.reference}</Reference>
        <Details booking={booking} zone={zone} />
        {home}
      </Message>
    );
  }
  if (outcome === 'CANCELLED') {
    return (
      <Message title="Not paid: the places were released">
        <p>
          The places were no longer held when the payment arrived. If you were charged, the payment
          is refunded in full.
        </p>
        <Details booking={booking} zone={zone} />
        {home}
      </Message>
    );
  }
  if (outcome === 'AWAITING_PAYMENT') {
    return (
      <Message title="Waiting for your payment">
        <Loading />
        <p className="text-ink-muted">This takes a few seconds once you have paid.</p>
      </Message>
    );
  }
  const open = waitingFor(booking.payment, now) === 'open';
  return (
    <Message title="Your payment has not arrived yet">
      {open ? (
        <p>
          The places are held for you until {whenLabel(booking.payment.expiresAt, zone)}. If you
          have not paid yet, you can do it now.
        </p>
      ) : (
        <p>The places were held for 30 minutes, and that time is up. Book again to pay.</p>
      )}
      <Details booking={booking} zone={zone} />
      {open && (
        <a href={booking.payment.url} className={buttonVariants({ size: 'large' })}>
          Pay now
        </a>
      )}
      {home}
    </Message>
  );
}

export function Confirmation({
  tenantSlug,
  business,
  zone,
  paid,
}: {
  tenantSlug: string;
  business: string;
  zone: string;
  // Back from Stripe after paying.
  paid: boolean;
}) {
  // undefined while the page is rendered on the server, which cannot see the browser's storage.
  const stored = useSyncExternalStore(
    never,
    () => sessionStorage.getItem(confirmationKey(tenantSlug)),
    () => undefined,
  );
  if (stored === undefined) return <Loading />;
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
  const { payment } = booking;
  if (payment) {
    const props = { tenantSlug, business, zone, paid, home };
    return <Paying {...props} booking={{ ...booking, payment }} />;
  }
  // A request sent again after its payment has been settled comes back without one.
  if (booking.status === 'CANCELLED') {
    return (
      <Message title="This booking was cancelled">
        <p>Its places are no longer held. Book again to choose a time.</p>
        <Details booking={booking} zone={zone} />
        {home}
      </Message>
    );
  }
  const confirmed = booking.status === 'CONFIRMED' || booking.status === 'COMPLETED';
  return (
    <Message title={confirmed ? 'Booking confirmed' : 'Booking request received'}>
      <p>
        {confirmed ? `${business} has confirmed it.` : `${business} still has to confirm it.`} Keep
        this reference:
      </p>
      <Reference>{booking.reference}</Reference>
      <Details booking={booking} zone={zone} />
      {home}
    </Message>
  );
}
