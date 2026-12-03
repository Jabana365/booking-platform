'use client';

import { loginSchema, type SessionUser } from '@booking/shared';
import { useRouter } from 'next/navigation';
import { useState, type SubmitEvent } from 'react';
import { Field, useFocusOnError } from '@/components/field';
import { words } from '@/components/load-failure';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { api, ApiError } from '@/lib/api/browser';
import { formBody, type Errors } from '@/lib/form';
import { safeNext } from '@/lib/next-path';
import { cn } from '@/lib/utils';

function refusal(error: unknown): string {
  if (error instanceof ApiError && error.status === 429) {
    return 'Too many tries. Wait a minute, then try again.';
  }
  return words(error);
}

export function LoginForm({ next }: { next: string | null }) {
  const router = useRouter();
  const [values, setValues] = useState({ email: '', password: '' });
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState('');
  const [sending, setSending] = useState(false);
  const form = useFocusOnError(errors);

  async function send(event: SubmitEvent) {
    event.preventDefault();
    const checked = formBody(loginSchema, values);
    setProblem('');
    setErrors('errors' in checked ? checked.errors : {});
    if ('errors' in checked) return;
    setSending(true);
    try {
      const { user } = await api<{ user: SessionUser }>('POST', '/api/auth/login', checked.body);
      router.replace(safeNext(next, user.role));
    } catch (error) {
      setProblem(refusal(error));
      setSending(false);
    }
  }

  const typed = (name: keyof typeof values) => ({
    name,
    value: values[name],
    onChange: (event: { target: { value: string } }) => {
      const { value } = event.target;
      setValues((before) => ({ ...before, [name]: value }));
    },
  });

  return (
    <form
      ref={form}
      noValidate
      // Before the page's scripts have run, a submitted password must not end up in the address.
      method="post"
      onSubmit={(event) => void send(event)}
      className={cn(card, 'mx-auto flex w-full max-w-md flex-col gap-4 p-5 sm:p-7')}
    >
      <h1 className="text-2xl font-bold">Sign in</h1>
      <Field label="Email" error={errors.email}>
        {(control) => (
          <Input {...control} {...typed('email')} type="email" autoComplete="username" required />
        )}
      </Field>
      <Field label="Password" error={errors.password}>
        {(control) => (
          <Input
            {...control}
            {...typed('password')}
            type="password"
            autoComplete="current-password"
            required
          />
        )}
      </Field>
      {problem && <Problem>{problem}</Problem>}
      <Button type="submit" size="large" disabled={sending}>
        {sending ? 'Signing in…' : 'Sign in'}
      </Button>
    </form>
  );
}
