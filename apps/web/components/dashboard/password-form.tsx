'use client';

import { changePasswordSchema } from '@booking/shared';
import { useState, type SubmitEvent } from 'react';
import { Field, useFocusOnError } from '@/components/field';
import { words } from '@/components/load-failure';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ApiError } from '@/lib/api/browser';
import { formBody, type Errors } from '@/lib/form';
import { useRequest } from '@/lib/use-request';
import { cn } from '@/lib/utils';

const empty = { currentPassword: '', newPassword: '' };

export function PasswordForm() {
  const request = useRequest();
  const [values, setValues] = useState(empty);
  const [errors, setErrors] = useState<Errors>({});
  const [outcome, setOutcome] = useState<{ done: boolean; text: string }>();
  const [sending, setSending] = useState(false);
  const form = useFocusOnError(errors);

  async function send(event: SubmitEvent) {
    event.preventDefault();
    const checked = formBody(changePasswordSchema, values);
    setOutcome(undefined);
    setErrors('errors' in checked ? checked.errors : {});
    if ('errors' in checked) return;
    setSending(true);
    try {
      await request('POST', '/api/auth/password', checked.body);
      setValues(empty);
      setOutcome({ done: true, text: 'Password changed. You are signed out everywhere else.' });
    } catch (error) {
      if (error instanceof ApiError && error.message === 'Current password is incorrect') {
        setErrors({ currentPassword: 'That is not your current password.' });
      } else {
        setOutcome({ done: false, text: words(error) });
      }
    }
    setSending(false);
  }

  const typed = (name: keyof typeof empty) => ({
    name,
    type: 'password',
    value: values[name],
    required: true,
    onChange: (event: { target: { value: string } }) => {
      const { value } = event.target;
      setValues((before) => ({ ...before, [name]: value }));
    },
  });

  return (
    <form
      ref={form}
      noValidate
      method="post"
      onSubmit={(event) => void send(event)}
      className={cn(card, 'flex max-w-md flex-col gap-4 p-5')}
    >
      <h2 className="text-lg font-bold">Change password</h2>
      <Field label="Current password" error={errors.currentPassword}>
        {(control) => (
          <Input {...control} {...typed('currentPassword')} autoComplete="current-password" />
        )}
      </Field>
      <Field label="New password" error={errors.newPassword} hint="At least 12 characters.">
        {(control) => (
          <Input {...control} {...typed('newPassword')} autoComplete="new-password" />
        )}
      </Field>
      {outcome &&
        (outcome.done ? (
          <p role="status" className="font-semibold">
            {outcome.text}
          </p>
        ) : (
          <Problem>{outcome.text}</Problem>
        ))}
      <Button type="submit" disabled={sending}>
        {sending ? 'Changing…' : 'Change password'}
      </Button>
    </form>
  );
}
