'use client';

import { useState, type SubmitEvent } from 'react';
import { Field, useFocusOnError } from '@/components/field';
import { words } from '@/components/load-failure';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ApiError } from '@/lib/api/browser';
import { tenantBody, type TenantValues } from '@/lib/business';
import type { Errors } from '@/lib/form';
import { slugFrom } from '@/lib/tour';
import { useRequest } from '@/lib/use-request';
import { cn } from '@/lib/utils';

const blank: TenantValues = {
  slug: '',
  name: '',
  contactEmail: '',
  timezone: 'UTC',
  currency: 'USD',
  ownerName: '',
  ownerEmail: '',
  ownerPassword: '',
};

export function TenantForm({ onCreated }: { onCreated: () => void }) {
  const request = useRequest();
  const [values, setValues] = useState(blank);
  const [ownSlug, setOwnSlug] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [outcome, setOutcome] = useState<{ done: boolean; text: string }>();
  const [sending, setSending] = useState(false);
  const form = useFocusOnError(errors);
  const set = (change: Partial<TenantValues>) =>
    setValues((before) => ({ ...before, ...change }));

  async function create(event: SubmitEvent) {
    event.preventDefault();
    const checked = tenantBody(values);
    setOutcome(undefined);
    setErrors('errors' in checked ? checked.errors : {});
    if ('errors' in checked) return;
    setSending(true);
    try {
      await request('POST', '/api/admin/tenants', checked.body);
      setValues(blank);
      setOwnSlug(false);
      setOutcome({ done: true, text: `${values.name.trim()} created.` });
      onCreated();
    } catch (error) {
      const taken = error instanceof ApiError && error.message === 'Slug or email already in use';
      const text = taken ? "The page address or the owner's email is already in use." : words(error);
      setOutcome({ done: false, text });
    }
    setSending(false);
  }

  const field = (
    name: keyof TenantValues,
    label: string,
    props: React.ComponentProps<'input'> = {},
    hint?: string,
  ) => (
    <Field label={label} error={errors[name]} {...(hint ? { hint } : {})}>
      {(control) => (
        <Input
          {...control}
          name={name}
          required
          autoComplete="off"
          value={values[name]}
          onChange={({ target }) => set({ [name]: target.value })}
          {...props}
        />
      )}
    </Field>
  );

  return (
    <form
      ref={form}
      noValidate
      method="post"
      onSubmit={(event) => void create(event)}
      className={cn(card, 'flex flex-col gap-4 p-5')}
    >
      <h2 className="text-lg font-bold">New business</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        {field('name', 'Business name', {
          maxLength: 100,
          onChange: ({ currentTarget: { value } }) =>
            set({ name: value, ...(ownSlug ? {} : { slug: slugFrom(value) }) }),
        })}
        {field(
          'slug',
          'Page address',
          {
            maxLength: 48,
            autoCapitalize: 'none',
            spellCheck: false,
            onChange: ({ currentTarget: { value } }) => {
              setOwnSlug(true);
              set({ slug: value });
            },
          },
          `/t/${values.slug || '…'} · cannot be changed later`,
        )}
        {field('contactEmail', 'Contact email', { type: 'email' })}
        {field('timezone', 'Time zone', { list: 'zones', spellCheck: false }, 'Such as Asia/Dubai')}
        {field('currency', 'Currency', { maxLength: 3, autoCapitalize: 'characters' })}
      </div>
      <datalist id="zones">
        {Intl.supportedValuesOf('timeZone').map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
      <h3 className="font-bold">Its owner</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        {field('ownerName', "Owner's name", { maxLength: 100 })}
        {field('ownerEmail', "Owner's email", { type: 'email' })}
        {field(
          'ownerPassword',
          "Owner's first password",
          { type: 'password', autoComplete: 'new-password' },
          'At least 12 characters.',
        )}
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
        {sending ? 'Creating…' : 'Create business'}
      </Button>
    </form>
  );
}
