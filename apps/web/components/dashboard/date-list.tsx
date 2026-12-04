'use client';

import type { SlotDto } from '@booking/shared';
import { useState, type SubmitEvent } from 'react';
import { SeriesForm } from '@/components/dashboard/series-form';
import { useSession } from '@/components/dashboard/session';
import { LoadFailure, words } from '@/components/load-failure';
import { Loading } from '@/components/loading';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { monthGrid } from '@/lib/calendar';
import { localDate, whenLabel, zoneLabel } from '@/lib/format';
import { capacityBody } from '@/lib/tour';
import { useLoad, useRequest } from '@/lib/use-request';
import { cn } from '@/lib/utils';

// The most one request of the API gives.
const SHOWN = 200;

interface RowProps {
  slot: SlotDto;
  zone: string;
  onChanged: () => void;
}

function DateRow({ slot, zone, onChanged }: RowProps) {
  const request = useRequest();
  const [capacity, setCapacity] = useState(String(slot.capacity));
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const when = whenLabel(slot.startsAt, zone);

  async function change(method: 'PATCH' | 'DELETE', body?: unknown) {
    setSaving(true);
    setProblem('');
    try {
      await request(method, `/api/tenant/slots/${slot.id}`, body);
    } catch (error) {
      setProblem(words(error));
    }
    onChanged();
    setAsking(false);
    setSaving(false);
  }

  function save(event: SubmitEvent) {
    event.preventDefault();
    const checked = capacityBody(capacity);
    if ('errors' in checked) setProblem(checked.errors.capacity ?? '');
    else void change('PATCH', checked.body);
  }

  return (
    <li className="flex flex-col gap-2 border-t border-line-soft px-4 py-3 first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 grow basis-52">
          <p className="font-semibold">{when}</p>
          <p className="text-sm text-ink-muted">
            {slot.booked} booked of {slot.capacity}
          </p>
        </div>
        <form onSubmit={save} noValidate className="flex items-center gap-2">
          <Input
            aria-label={`Places on ${when}`}
            inputMode="numeric"
            className="w-20"
            value={capacity}
            onChange={({ target }) => setCapacity(target.value)}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={saving || capacity.trim() === String(slot.capacity)}
          >
            Save
          </Button>
        </form>
        <Button
          variant="danger"
          aria-label={`Delete ${when}`}
          disabled={saving || asking}
          onClick={() => setAsking(true)}
        >
          Delete
        </Button>
      </div>
      {asking && (
        <div className="flex flex-wrap items-center gap-2 rounded-control border border-danger p-3">
          <p className="grow font-semibold">Delete this date? This is final.</p>
          <Button variant="danger" disabled={saving} onClick={() => void change('DELETE')}>
            Yes, delete it
          </Button>
          <Button variant="outline" disabled={saving} onClick={() => setAsking(false)}>
            Keep it
          </Button>
        </div>
      )}
      {problem && <Problem>{problem}</Problem>}
    </li>
  );
}

export function DateList({ tourId }: { tourId: string }) {
  const { tenant } = useSession();
  const found = useLoad<{ slots: SlotDto[] }>(
    `/api/tenant/packages/${tourId}/slots?limit=${SHOWN}`,
  );
  const slots = found.data?.slots;
  const months = Map.groupBy(slots ?? [], (slot) =>
    localDate(slot.startsAt, tenant.timezone).slice(0, 7),
  );
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-bold">Dates to come</h2>
        <p className="text-sm text-ink-muted">
          {zoneLabel(tenant.timezone)}. Set places to 0 to close a date nobody has booked.
        </p>
      </div>
      <SeriesForm tourId={tourId} onAdded={found.reload} />
      {found.error ? <LoadFailure error={found.error} retry={found.reload} /> : null}
      {!slots && !found.error && <Loading />}
      {slots?.length === 0 && <p className="text-ink-muted">No dates to come.</p>}
      {[...months].map(([month, dates]) => (
        <div key={month} className="flex flex-col gap-2">
          <h3 className="font-semibold">{monthGrid(month).title}</h3>
          <ul className={cn(card, 'overflow-hidden')}>
            {dates.map((slot) => (
              <DateRow
                // A new capacity starts the field afresh.
                key={`${slot.id}:${slot.capacity}`}
                slot={slot}
                zone={tenant.timezone}
                onChanged={found.reload}
              />
            ))}
          </ul>
        </div>
      ))}
      {slots?.length === SHOWN && (
        <p className="text-sm text-ink-muted">Only the next {SHOWN} dates are shown.</p>
      )}
    </section>
  );
}
