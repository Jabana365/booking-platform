'use client';

import type { PackageDto } from '@booking/shared';
import { useRouter, useSearchParams } from 'next/navigation';
import { Field } from '@/components/field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import {
  bookingRefinements,
  inquiryRefinements,
  refinementsOf,
  type RefinementName,
} from '@/lib/filters';
import { withQuery } from '@/lib/picker';
import { useLoad } from '@/lib/use-request';

const wording = {
  bookings: { names: bookingRefinements, from: 'Departing from', to: 'Departing to' },
  inquiries: { names: inquiryRefinements, from: 'Asked from', to: 'Asked to' },
} as const;

const payments = [
  ['OPEN', 'Awaiting payment'],
  ['PAID', 'Paid'],
  ['REFUNDED', 'Refunded'],
  ['REFUND_FAILED', 'Refund failed'],
  ['NONE', 'No payment'],
] as const;

// Narrows a list by what the address says, and says it in the address, so that a filtered view can
// be bookmarked or sent to a colleague. Everything else the address holds is kept.
export function FilterBar({ path, kind }: { path: string; kind: keyof typeof wording }) {
  const router = useRouter();
  const params = useSearchParams();
  const { names, from, to } = wording[kind];
  const chosen = refinementsOf(params, names);
  const tours = useLoad<{ packages: PackageDto[] }>('/api/tenant/packages').data?.packages;
  const known = chosen.tour === undefined || tours?.some((tour) => tour.id === chosen.tour);

  function go(next: Record<string, string>) {
    router.replace(withQuery(path, next), { scroll: false });
  }
  function change(name: RefinementName, value: string) {
    const kept = [...params].filter(([key]) => key !== name);
    go(Object.fromEntries(value === '' ? kept : [...kept, [name, value]]));
  }
  function clear() {
    const asked: readonly string[] = names;
    go(Object.fromEntries([...params].filter(([key]) => !asked.includes(key))));
  }

  return (
    <div role="group" aria-label="Narrow the list" className="flex flex-wrap items-end gap-3">
      <div className="basis-48">
        <Field label="Tour">
          {(control) => (
            <Select
              {...control}
              value={chosen.tour ?? ''}
              onChange={(event) => change('tour', event.target.value)}
            >
              <option value="">All tours</option>
              {tours?.map((tour) => (
                <option key={tour.id} value={tour.id}>
                  {tour.title}
                </option>
              ))}
              {/* A tour the address names that is not in the list: still shown as chosen. */}
              {tours && !known && chosen.tour && <option value={chosen.tour}>Another tour</option>}
            </Select>
          )}
        </Field>
      </div>
      {names.includes('payment') && (
        <div className="basis-44">
          <Field label="Payment">
            {(control) => (
              <Select
                {...control}
                value={chosen.payment ?? ''}
                onChange={(event) => change('payment', event.target.value)}
              >
                <option value="">Any</option>
                {payments.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      )}
      <div className="basis-40">
        <Field label={from}>
          {(control) => (
            <Input
              {...control}
              type="date"
              value={chosen.from ?? ''}
              max={chosen.to}
              onChange={(event) => change('from', event.target.value)}
            />
          )}
        </Field>
      </div>
      <div className="basis-40">
        <Field label={to}>
          {(control) => (
            <Input
              {...control}
              type="date"
              value={chosen.to ?? ''}
              min={chosen.from}
              onChange={(event) => change('to', event.target.value)}
            />
          )}
        </Field>
      </div>
      {Object.keys(chosen).length > 0 && (
        <Button variant="outline" onClick={clear}>
          Clear filters
        </Button>
      )}
    </div>
  );
}
