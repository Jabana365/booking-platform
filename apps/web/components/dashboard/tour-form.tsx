'use client';

import type { PackageDto } from '@booking/shared';
import { useState, type SubmitEvent } from 'react';
import { useSession } from '@/components/dashboard/session';
import { Field, useFocusOnError } from '@/components/field';
import { words } from '@/components/load-failure';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ApiError } from '@/lib/api/browser';
import type { Errors } from '@/lib/form';
import { priceText, slugFrom, tourBody, type TourValues } from '@/lib/tour';
import { useRequest } from '@/lib/use-request';
import { cn } from '@/lib/utils';

const blank: TourValues = {
  title: '',
  slug: '',
  description: '',
  price: '',
  duration: '',
  isPublished: false,
};

// A new tour, or a change to one.
export function TourForm({
  tour,
  onSaved,
  onCancel,
}: {
  tour?: PackageDto;
  onSaved: (saved: PackageDto) => void;
  onCancel: () => void;
}) {
  const { tenant } = useSession();
  const request = useRequest();
  const [values, setValues] = useState<TourValues>(() =>
    tour
      ? {
          ...tour,
          price: priceText(tour.priceCents, tenant.currency),
          duration: tour.durationMinutes === null ? '' : String(tour.durationMinutes),
        }
      : blank,
  );
  // The address follows the title until somebody writes their own.
  const [ownSlug, setOwnSlug] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState(false);
  const form = useFocusOnError(errors);
  const set = (change: Partial<TourValues>) => setValues((before) => ({ ...before, ...change }));

  async function save(event: SubmitEvent) {
    event.preventDefault();
    const checked = tourBody(values, tenant.currency, tour ? 'edit' : 'new');
    setProblem('');
    setErrors('errors' in checked ? checked.errors : {});
    if ('errors' in checked) return;
    setSaving(true);
    try {
      const { package: saved } = await request<{ package: PackageDto }>(
        tour ? 'PATCH' : 'POST',
        tour ? `/api/tenant/packages/${tour.id}` : '/api/tenant/packages',
        checked.body,
      );
      onSaved(saved);
    } catch (error) {
      if (error instanceof ApiError && error.message === 'Slug already in use') {
        setErrors({ slug: 'Another tour already uses this address.' });
      } else {
        setProblem(words(error));
      }
      setSaving(false);
    }
  }

  return (
    <form
      ref={form}
      noValidate
      method="post"
      onSubmit={(event) => void save(event)}
      className={cn(card, 'flex flex-col gap-4 p-5')}
    >
      <h2 className="text-lg font-bold">{tour ? 'Edit tour' : 'New tour'}</h2>
      <Field label="Title" error={errors.title}>
        {(control) => (
          <Input
            {...control}
            required
            maxLength={100}
            value={values.title}
            onChange={({ target }) =>
              set({
                title: target.value,
                ...(tour || ownSlug ? {} : { slug: slugFrom(target.value) }),
              })
            }
          />
        )}
      </Field>
      {!tour && (
        <Field
          label="Page address"
          error={errors.slug}
          hint={`/t/${tenant.slug}/${values.slug || '…'} · cannot be changed later`}
        >
          {(control) => (
            <Input
              {...control}
              required
              maxLength={48}
              autoCapitalize="none"
              spellCheck={false}
              value={values.slug}
              onChange={({ target }) => {
                setOwnSlug(true);
                set({ slug: target.value });
              }}
            />
          )}
        </Field>
      )}
      <Field label="Description" error={errors.description}>
        {(control) => (
          <Textarea
            {...control}
            required
            rows={6}
            maxLength={5000}
            value={values.description}
            onChange={({ target }) => set({ description: target.value })}
          />
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={`Price per person (${tenant.currency})`} error={errors.price}>
          {(control) => (
            <Input
              {...control}
              required
              inputMode="decimal"
              value={values.price}
              onChange={({ target }) => set({ price: target.value })}
            />
          )}
        </Field>
        <Field label="Length in minutes (optional)" error={errors.duration}>
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              value={values.duration}
              onChange={({ target }) => set({ duration: target.value })}
            />
          )}
        </Field>
      </div>
      {!tour && (
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            className="size-5 accent-ink"
            checked={values.isPublished}
            onChange={({ target }) => set({ isPublished: target.checked })}
          />
          Publish straight away
        </label>
      )}
      {problem && <Problem>{problem}</Problem>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={saving}>
          {saving ? 'Saving…' : tour ? 'Save changes' : 'Create tour'}
        </Button>
        <Button variant="outline" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
