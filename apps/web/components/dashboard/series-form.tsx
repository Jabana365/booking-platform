'use client';

import type { SeriesResultDto } from '@booking/shared';
import { useState, type SubmitEvent } from 'react';
import { useSession } from '@/components/dashboard/session';
import { Field, useFocusOnError } from '@/components/field';
import { words } from '@/components/load-failure';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import type { Errors } from '@/lib/form';
import { zoneLabel } from '@/lib/format';
import { seriesBody, seriesOutcome } from '@/lib/tour';
import { useRequest } from '@/lib/use-request';
import { cn } from '@/lib/utils';

const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const blank = { date: '', from: '', until: '', time: '', capacity: '' };

export function SeriesForm({ tourId, onAdded }: { tourId: string; onAdded: () => void }) {
  const { tenant } = useSession();
  const request = useRequest();
  const [weekly, setWeekly] = useState(false);
  const [values, setValues] = useState(blank);
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [errors, setErrors] = useState<Errors>({});
  const [outcome, setOutcome] = useState<{ done: boolean; text: string }>();
  const [sending, setSending] = useState(false);
  const form = useFocusOnError(errors);

  function choose(mode: boolean) {
    setWeekly(mode);
    setErrors({});
    setOutcome(undefined);
  }

  async function add(event: SubmitEvent) {
    event.preventDefault();
    const { date, from, until, time, capacity } = values;
    const checked = seriesBody(
      weekly ? { from, until, weekdays, time, capacity } : { date, time, capacity },
    );
    setOutcome(undefined);
    setErrors('errors' in checked ? checked.errors : {});
    if ('errors' in checked) return;
    setSending(true);
    try {
      const { series } = await request<{ series: SeriesResultDto }>(
        'POST',
        `/api/tenant/packages/${tourId}/slots/repeat`,
        checked.body,
      );
      setOutcome({ done: series.created > 0, text: seriesOutcome(series, !weekly) });
      onAdded();
    } catch (error) {
      setOutcome({ done: false, text: words(error).replace(/^body: /, 'This ') });
    }
    setSending(false);
  }

  const input = (name: keyof typeof blank, label: string, type: string) => (
    <Field label={label} error={errors[name]}>
      {(control) => (
        <Input
          {...control}
          type={type}
          inputMode={type === 'text' ? 'numeric' : undefined}
          required
          value={values[name]}
          onChange={({ target }) => setValues((before) => ({ ...before, [name]: target.value }))}
        />
      )}
    </Field>
  );

  return (
    <form
      ref={form}
      noValidate
      method="post"
      onSubmit={(event) => void add(event)}
      className={cn(card, 'flex flex-col gap-4 p-4')}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold">Add dates</h3>
        <div className="flex gap-2">
          {[false, true].map((mode) => (
            <Button
              key={String(mode)}
              variant="outline"
              aria-pressed={weekly === mode}
              className={cn(weekly === mode && 'border-ink bg-ink text-surface hover:bg-ink')}
              onClick={() => choose(mode)}
            >
              {mode ? 'Weekly series' : 'One date'}
            </Button>
          ))}
        </div>
      </div>
      {weekly && (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 font-semibold">On these days</legend>
          <div className="flex flex-wrap gap-x-4">
            {dayNames.map((name, index) => (
              <label key={name} className="flex min-h-11 min-w-16 items-center gap-2">
                <input
                  type="checkbox"
                  className="size-5 accent-ink"
                  aria-invalid={errors.weekdays ? true : undefined}
                  checked={weekdays.includes(index + 1)}
                  onChange={({ target }) =>
                    setWeekdays((before) =>
                      target.checked
                        ? [...before, index + 1].sort()
                        : before.filter((day) => day !== index + 1),
                    )
                  }
                />
                {name}
              </label>
            ))}
          </div>
          {errors.weekdays && <p className="text-sm text-danger">{errors.weekdays}</p>}
        </fieldset>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {weekly ? (
          <>
            {input('from', 'First day', 'date')}
            {input('until', 'Last day', 'date')}
          </>
        ) : (
          input('date', 'Date', 'date')
        )}
        {input('time', `Start (${zoneLabel(tenant.timezone)})`, 'time')}
        {input('capacity', 'Places', 'text')}
      </div>
      {outcome &&
        (outcome.done ? (
          <p role="status" className="font-semibold">
            {outcome.text}
          </p>
        ) : (
          <Problem>{outcome.text}</Problem>
        ))}
      <Button type="submit" disabled={sending}>
        {sending ? 'Adding…' : weekly ? 'Add these dates' : 'Add date'}
      </Button>
    </form>
  );
}
