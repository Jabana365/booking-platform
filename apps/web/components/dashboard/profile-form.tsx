'use client';

import type { CSSProperties, SubmitEvent } from 'react';
import { useState } from 'react';
import { useSession } from '@/components/dashboard/session';
import { Field, useFocusOnError } from '@/components/field';
import { words } from '@/components/load-failure';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { brandColours } from '@/lib/brand';
import { profileBody, type ProfileValues } from '@/lib/business';
import type { Errors } from '@/lib/form';
import { useRequest } from '@/lib/use-request';
import { cn } from '@/lib/utils';

export function ProfileForm() {
  const { tenant, reload } = useSession();
  const request = useRequest();
  const [values, setValues] = useState<ProfileValues>({
    name: tenant.name,
    contactEmail: tenant.contactEmail,
    brandColor: tenant.brandColor ?? '',
  });
  const [errors, setErrors] = useState<Errors>({});
  const [outcome, setOutcome] = useState<{ done: boolean; text: string }>();
  const [saving, setSaving] = useState(false);
  const form = useFocusOnError(errors);
  const set = (change: Partial<ProfileValues>) => {
    setOutcome(undefined);
    setValues((before) => ({ ...before, ...change }));
  };
  const { brand, onBrand } = brandColours(values.brandColor.trim());

  async function save(event: SubmitEvent) {
    event.preventDefault();
    const checked = profileBody(values);
    setOutcome(undefined);
    setErrors('errors' in checked ? checked.errors : {});
    if ('errors' in checked) return;
    setSaving(true);
    try {
      await request('PATCH', '/api/tenant', checked.body);
      setOutcome({ done: true, text: 'Saved.' });
      reload();
    } catch (error) {
      setOutcome({ done: false, text: words(error) });
    }
    setSaving(false);
  }

  return (
    <form
      ref={form}
      noValidate
      method="post"
      onSubmit={(event) => void save(event)}
      className={cn(card, 'flex flex-col gap-4 p-5')}
    >
      <h2 className="text-lg font-bold">The business</h2>
      <Field label="Business name" error={errors.name}>
        {(control) => (
          <Input
            {...control}
            required
            maxLength={100}
            value={values.name}
            onChange={({ target }) => set({ name: target.value })}
          />
        )}
      </Field>
      <Field label="Contact email" error={errors.contactEmail}>
        {(control) => (
          <Input
            {...control}
            type="email"
            required
            value={values.contactEmail}
            onChange={({ target }) => set({ contactEmail: target.value })}
          />
        )}
      </Field>
      <Field
        label="Brand colour (optional)"
        error={errors.brandColor}
        hint="Such as #0b6e75. Leave empty for the usual colour."
      >
        {(control) => (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              {...control}
              className="w-32"
              maxLength={7}
              autoCapitalize="none"
              spellCheck={false}
              value={values.brandColor}
              onChange={({ target }) => set({ brandColor: target.value })}
            />
            <input
              type="color"
              aria-label="Pick a colour"
              className="h-11 w-14 rounded-control border border-field bg-surface p-1"
              value={brand}
              onChange={({ target }) => set({ brandColor: target.value })}
            />
            <span
              className="rounded-control bg-(--sample) px-4 py-2.5 font-semibold text-(--on-sample)"
              style={{ '--sample': brand, '--on-sample': onBrand } as CSSProperties}
            >
              Sample
            </span>
          </div>
        )}
      </Field>
      <p className="text-sm text-ink-muted">
        Page address /t/{tenant.slug} · {tenant.timezone} · {tenant.currency}
      </p>
      {outcome &&
        (outcome.done ? (
          <p role="status" className="font-semibold">
            {outcome.text}
          </p>
        ) : (
          <Problem>{outcome.text}</Problem>
        ))}
      <Button type="submit" disabled={saving}>
        {saving ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}
