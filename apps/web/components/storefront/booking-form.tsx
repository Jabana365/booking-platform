'use client';

import { createBookingSchema, type BookingConfirmationDto } from '@booking/shared';
import Link from '@/components/storefront/link';
import { useRouter } from 'next/navigation';
import { useState, type SubmitEvent } from 'react';
import { Field, useFocusOnError } from '@/components/field';
import { Problem } from '@/components/problem';
import { useBookingDraft } from '@/components/storefront/booking-draft';
import { confirmationKey } from '@/components/storefront/confirmation';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api/browser';
import { formBody, type Errors } from '@/lib/form';
import { requestProblem, type Problem as Failure } from '@/lib/outcome';

export function BookingForm({
  tenantSlug,
  slotId,
  partySize,
  backHref,
  askHref,
}: {
  tenantSlug: string;
  slotId: string;
  partySize: number;
  backHref: string;
  askHref: string;
}) {
  const router = useRouter();
  const draft = useBookingDraft();
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  const form = useFocusOnError(errors);
  const problem = draft.unsure === slotId ? requestProblem(null, 'booking') : failure;

  async function send(event: SubmitEvent) {
    event.preventDefault();
    const checked = formBody(createBookingSchema, { ...draft.details, slotId, partySize });
    setFailure(null);
    setErrors('errors' in checked ? checked.errors : {});
    if ('errors' in checked) return;
    setSending(true);
    try {
      const url = `/api/t/${tenantSlug}/bookings`;
      const { booking } = await api<{ booking: BookingConfirmationDto }>('POST', url, checked.body);
      sessionStorage.setItem(confirmationKey(tenantSlug), JSON.stringify(booking));
      // Replaced, so that Back does not lead to the form that has already been sent.
      router.replace(`/t/${tenantSlug}/booked`);
    } catch (error) {
      const found = requestProblem(error, 'booking');
      if (found.next === 'ask') draft.setUnsure(slotId);
      setFailure(found);
      setSending(false);
    }
  }

  const typed = (name: keyof typeof draft.details) => ({
    name,
    value: draft.details[name],
    onChange: (event: { target: { value: string } }) => draft.set(name, event.target.value),
  });

  return (
    <form
      ref={form}
      noValidate
      onSubmit={(event) => void send(event)}
      className="flex flex-col gap-4"
    >
      <h2 className="text-xl font-bold">Your details</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name (required)" error={errors.customerName}>
          {(control) => (
            <Input {...control} {...typed('customerName')} autoComplete="name" required />
          )}
        </Field>
        <Field label="Email (required)" error={errors.customerEmail}>
          {(control) => (
            <Input
              {...control}
              {...typed('customerEmail')}
              type="email"
              autoComplete="email"
              required
            />
          )}
        </Field>
      </div>
      <Field label="Phone (optional)" error={errors.customerPhone}>
        {(control) => (
          <Input {...control} {...typed('customerPhone')} type="tel" autoComplete="tel" />
        )}
      </Field>
      <Field label="Notes for the business (optional)" error={errors.notes}>
        {(control) => <Textarea {...control} {...typed('notes')} rows={3} maxLength={1000} />}
      </Field>
      {(errors.slotId || errors.partySize) && (
        <Problem>That time cannot be requested. Choose another.</Problem>
      )}
      {/* The message stays with the button: a bar stuck to the window's edge would hide it. */}
      <div className="sticky bottom-0 flex flex-col items-stretch gap-3 bg-surface py-2 sm:items-end">
        {problem && <Problem>{problem.message}</Problem>}
        {problem?.next === 'choose-again' ? (
          <Link href={backHref} className={buttonVariants({ size: 'large' })}>
            Choose another time
          </Link>
        ) : problem?.next === 'ask' ? (
          <Link href={askHref} className={buttonVariants({ size: 'large' })}>
            Ask the business
          </Link>
        ) : (
          <Button type="submit" size="large" disabled={sending} className="sm:w-64">
            {sending ? 'Sending…' : 'Request booking'}
          </Button>
        )}
      </div>
    </form>
  );
}
