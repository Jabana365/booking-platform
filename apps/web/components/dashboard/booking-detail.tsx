'use client';

import type { BookingDto, BookingStatus } from '@booking/shared';
import { useState } from 'react';
import { bookingStatus, StatusBadge } from '@/components/dashboard/status-badge';
import { useSession } from '@/components/dashboard/session';
import { words } from '@/components/load-failure';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { allowedActions, completeLater } from '@/lib/days';
import { money, peopleLabel, whenLabel, zoneLabel } from '@/lib/format';
import { paymentLabel } from '@/lib/payments';
import { useRequest } from '@/lib/use-request';

export const customer = (booking: BookingDto) => booking.customerName ?? 'Details erased';

export function BookingDetail({
  booking,
  onChanged,
}: {
  booking: BookingDto;
  onChanged: () => void;
}) {
  const { tenant } = useSession();
  const request = useRequest();
  const [now] = useState(() => new Date());
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const allowed = allowedActions(booking, now);
  const later = completeLater(booking, now);

  async function move(status: BookingStatus) {
    setSaving(true);
    setProblem('');
    try {
      await request('PATCH', `/api/tenant/bookings/${booking.id}`, { status });
    } catch (error) {
      setProblem(words(error));
    }
    // Read again either way: a refusal usually means somebody else got there first.
    onChanged();
    setAsking(false);
    setSaving(false);
  }

  async function refundAgain() {
    setSaving(true);
    setProblem('');
    try {
      await request('POST', `/api/tenant/bookings/${booking.id}/refund`);
    } catch (error) {
      setProblem(words(error));
    }
    onChanged();
    setSaving(false);
  }

  const { payment } = booking;
  const cancelling =
    payment?.status === 'PAID'
      ? 'Cancel this booking? The payment is refunded in full and its places are freed. This is final.'
      : booking.status === 'AWAITING_PAYMENT'
        ? 'Cancel this booking? The visitor can no longer pay, and its places are freed. This is final.'
        : 'Cancel this booking? Its places are freed. This is final.';

  const contact = 'inline-flex min-h-11 items-center underline';
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold tracking-wider">{booking.reference}</h2>
        <StatusBadge {...bookingStatus[booking.status]} />
      </div>
      <div>
        <p className="font-semibold">{customer(booking)}</p>
        {booking.customerEmail && (
          <p>
            <a className={contact} href={`mailto:${booking.customerEmail}`}>
              {booking.customerEmail}
            </a>
          </p>
        )}
        {booking.customerPhone && (
          <p>
            <a className={contact} href={`tel:${booking.customerPhone}`}>
              {booking.customerPhone}
            </a>
          </p>
        )}
      </div>
      <div className="text-ink-soft">
        <p className="font-semibold">{booking.slot.packageTitle}</p>
        <p>
          {whenLabel(booking.slot.startsAt, tenant.timezone)} ({zoneLabel(tenant.timezone)})
        </p>
        <p>
          {peopleLabel(booking.partySize)} · {money(booking.totalCents, booking.currency)}
        </p>
        <p className="text-sm text-ink-muted">
          Requested {whenLabel(booking.createdAt, tenant.timezone)}
        </p>
      </div>
      {booking.notes && (
        <p className="rounded-control bg-page p-3 whitespace-pre-line">{booking.notes}</p>
      )}
      {payment && (
        <div className="flex flex-col items-start gap-2">
          <p>
            <span className="font-semibold">Payment:</span> {paymentLabel(payment.status)} ·{' '}
            {money(payment.amountCents, payment.currency)}
          </p>
          {payment.status === 'REFUND_FAILED' && (
            <>
              <Problem>Stripe could not refund it: {payment.refundFailure}</Problem>
              <Button variant="outline" disabled={saving} onClick={() => void refundAgain()}>
                Try refund again
              </Button>
            </>
          )}
        </div>
      )}
      {problem && <Problem>{problem}</Problem>}
      {asking ? (
        <div className="flex flex-col gap-2 rounded-control border border-danger p-3">
          <p className="font-semibold">{cancelling}</p>
          <Button variant="danger" disabled={saving} onClick={() => void move('CANCELLED')}>
            Yes, cancel it
          </Button>
          <Button variant="outline" disabled={saving} onClick={() => setAsking(false)}>
            Keep it
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {allowed.includes('confirm') && (
            <Button size="large" disabled={saving} onClick={() => void move('CONFIRMED')}>
              Confirm booking
            </Button>
          )}
          {allowed.includes('complete') && (
            <Button size="large" disabled={saving} onClick={() => void move('COMPLETED')}>
              Mark completed
            </Button>
          )}
          {later && (
            <>
              <Button size="large" disabled aria-describedby="complete-later">
                Mark completed
              </Button>
              <p id="complete-later" className="text-sm text-ink-muted">
                Available once the tour has started.
              </p>
            </>
          )}
          {allowed.includes('cancel') && (
            <Button variant="danger" disabled={saving} onClick={() => setAsking(true)}>
              Cancel booking
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
