'use client';

import { createInquirySchema } from '@booking/shared';
import Link from '@/components/storefront/link';
import { useRef, useState, type SubmitEvent } from 'react';
import { Field, useFocusOnError } from '@/components/field';
import { Message } from '@/components/message';
import { Problem } from '@/components/problem';
import { Button, buttonVariants } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api/browser';
import { formBody, type Errors } from '@/lib/form';
import { requestProblem, type Problem as Failure } from '@/lib/outcome';
import { cn } from '@/lib/utils';

export function InquiryForm({
  tenantSlug,
  business,
  tours,
  about,
}: {
  tenantSlug: string;
  business: string;
  tours: { slug: string; title: string }[];
  about: string;
}) {
  const [values, setValues] = useState({
    name: '',
    email: '',
    phone: '',
    packageSlug: about,
    message: '',
  });
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<Failure | null>(null);
  const [state, setState] = useState<'writing' | 'sending' | 'sent'>('writing');
  const form = useFocusOnError(errors);
  // Kept until the question has arrived, so that sending again after a lost answer sends it once.
  const key = useRef<string | null>(null);
  const home = (
    <Link href={`/t/${tenantSlug}`} className={buttonVariants({ variant: 'outline' })}>
      See all tours
    </Link>
  );

  if (state === 'sent') {
    return (
      <Message title="Message sent">
        <p>{business} will reply to the email address you gave.</p>
        {home}
      </Message>
    );
  }

  async function send(event: SubmitEvent) {
    event.preventDefault();
    const checked = formBody(createInquirySchema, values);
    setFailure(null);
    setErrors('errors' in checked ? checked.errors : {});
    if ('errors' in checked) return;
    setState('sending');
    try {
      key.current ??= crypto.randomUUID();
      const headers = { 'idempotency-key': key.current };
      await api('POST', `/api/t/${tenantSlug}/inquiries`, checked.body, headers);
      key.current = null;
      setState('sent');
    } catch (error) {
      setFailure(requestProblem(error, 'question'));
      setState('writing');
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
      onSubmit={(event) => void send(event)}
      className={cn(card, 'mx-auto mt-2 flex max-w-2xl flex-col gap-4 p-4 sm:p-6')}
    >
      <h1 className="text-2xl font-bold">Ask {business}</h1>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name (required)" error={errors.name}>
          {(control) => <Input {...control} {...typed('name')} autoComplete="name" required />}
        </Field>
        <Field label="Email (required)" error={errors.email}>
          {(control) => (
            <Input {...control} {...typed('email')} type="email" autoComplete="email" required />
          )}
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Phone (optional)" error={errors.phone}>
          {(control) => <Input {...control} {...typed('phone')} type="tel" autoComplete="tel" />}
        </Field>
        <Field label="About (optional)" error={errors.packageSlug}>
          {(control) => (
            <Select {...control} {...typed('packageSlug')}>
              <option value="">No particular tour</option>
              {tours.map((tour) => (
                <option key={tour.slug} value={tour.slug}>
                  {tour.title}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <Field label="Message (required)" error={errors.message}>
        {(control) => (
          <Textarea {...control} {...typed('message')} rows={6} maxLength={2000} required />
        )}
      </Field>
      {failure && <Problem>{failure.message}</Problem>}
      <div className="flex flex-wrap justify-end gap-3">
        {failure?.next === 'ask' ? (
          home
        ) : (
          <Button
            type="submit"
            size="large"
            disabled={state === 'sending'}
            className="w-full sm:w-64"
          >
            {state === 'sending' ? 'Sending…' : 'Send message'}
          </Button>
        )}
      </div>
    </form>
  );
}
