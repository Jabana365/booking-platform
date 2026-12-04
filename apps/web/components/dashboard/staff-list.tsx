'use client';

import { createStaffSchema, type StaffDto } from '@booking/shared';
import { useState, type SubmitEvent } from 'react';
import { staffStatus, StatusBadge } from '@/components/dashboard/status-badge';
import { Field, useFocusOnError } from '@/components/field';
import { LoadFailure, words } from '@/components/load-failure';
import { Loading } from '@/components/loading';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ApiError } from '@/lib/api/browser';
import { formBody, type Errors } from '@/lib/form';
import { useLoad, useRequest } from '@/lib/use-request';
import { cn } from '@/lib/utils';

const blank = { name: '', email: '', password: '' };

function AddStaff({ onAdded }: { onAdded: () => void }) {
  const request = useRequest();
  const [values, setValues] = useState(blank);
  const [errors, setErrors] = useState<Errors>({});
  const [outcome, setOutcome] = useState<{ done: boolean; text: string }>();
  const [sending, setSending] = useState(false);
  const form = useFocusOnError(errors);

  async function add(event: SubmitEvent) {
    event.preventDefault();
    const checked = formBody(createStaffSchema, values);
    setOutcome(undefined);
    setErrors('errors' in checked ? checked.errors : {});
    if ('errors' in checked) return;
    setSending(true);
    try {
      await request('POST', '/api/tenant/staff', checked.body);
      setValues(blank);
      setOutcome({ done: true, text: 'Account added.' });
      onAdded();
    } catch (error) {
      if (error instanceof ApiError && error.message === 'Email already in use') {
        setErrors({ email: 'That email already has an account.' });
      } else {
        setOutcome({ done: false, text: words(error) });
      }
    }
    setSending(false);
  }

  const typed = (name: keyof typeof blank) => ({
    name,
    required: true,
    value: values[name],
    onChange: ({ target }: { target: { value: string } }) => {
      const { value } = target;
      setValues((before) => ({ ...before, [name]: value }));
    },
  });

  return (
    <form
      ref={form}
      noValidate
      method="post"
      autoComplete="off"
      onSubmit={(event) => void add(event)}
      className="flex flex-col gap-4 border-t border-line-soft pt-4"
    >
      <h3 className="font-bold">Add a staff account</h3>
      <Field label="Name" error={errors.name}>
        {(control) => <Input {...control} {...typed('name')} maxLength={100} />}
      </Field>
      <Field label="Email" error={errors.email}>
        {(control) => <Input {...control} {...typed('email')} type="email" />}
      </Field>
      <Field
        label="Password"
        error={errors.password}
        hint="At least 12 characters. Pass it on privately; they can change it under Account."
      >
        {(control) => (
          <Input {...control} {...typed('password')} type="password" autoComplete="new-password" />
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
        {sending ? 'Adding…' : 'Add account'}
      </Button>
    </form>
  );
}

export function StaffList() {
  const request = useRequest();
  const found = useLoad<{ staff: StaffDto[] }>('/api/tenant/staff');
  const [saving, setSaving] = useState('');
  const [problem, setProblem] = useState('');

  async function setDisabled({ id }: StaffDto, disabled: boolean) {
    setSaving(id);
    setProblem('');
    try {
      await request('PATCH', `/api/tenant/staff/${id}`, { disabled });
    } catch (error) {
      setProblem(words(error));
    }
    found.reload();
    setSaving('');
  }

  const staff = found.data?.staff;
  return (
    <section className={cn(card, 'flex flex-col gap-4 p-5')}>
      <div>
        <h2 className="text-lg font-bold">Accounts</h2>
        <p className="text-sm text-ink-muted">Disabling an account signs it out everywhere.</p>
      </div>
      {found.error ? <LoadFailure error={found.error} retry={found.reload} /> : null}
      {!staff && !found.error && <Loading />}
      {problem && <Problem>{problem}</Problem>}
      <ul className="flex flex-col">
        {staff?.map((member) => (
          <li
            key={member.id}
            className="flex flex-wrap items-center gap-3 border-t border-line-soft py-3"
          >
            <div className="min-w-0 grow basis-48">
              <p className="font-semibold">{member.name}</p>
              <p className="text-sm text-ink-muted">
                {member.role === 'TENANT_OWNER' ? 'Owner' : 'Staff'} · {member.email}
              </p>
            </div>
            {member.disabled && <StatusBadge {...staffStatus.disabled} />}
            {member.role === 'TENANT_STAFF' && (
              <Button
                variant={member.disabled ? 'outline' : 'danger'}
                aria-label={`${member.disabled ? 'Enable' : 'Disable'} ${member.name}`}
                disabled={saving === member.id}
                onClick={() => void setDisabled(member, !member.disabled)}
              >
                {member.disabled ? 'Enable' : 'Disable'}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <AddStaff onAdded={found.reload} />
    </section>
  );
}
