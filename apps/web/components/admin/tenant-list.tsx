'use client';

import type { TenantDto, TenantStatus } from '@booking/shared';
import Link from 'next/link';
import { useState } from 'react';
import { TenantForm } from '@/components/admin/tenant-form';
import { StatusBadge, tenantStatus } from '@/components/dashboard/status-badge';
import { LoadFailure, words } from '@/components/load-failure';
import { Loading } from '@/components/loading';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { useLoad, useRequest } from '@/lib/use-request';
import { cn } from '@/lib/utils';

function Tenant({ tenant, onChanged }: { tenant: TenantDto; onChanged: () => void }) {
  const request = useRequest();
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const active = tenant.status === 'ACTIVE';

  async function move(status: TenantStatus) {
    setSaving(true);
    setProblem('');
    try {
      await request('PATCH', `/api/admin/tenants/${tenant.id}`, { status });
    } catch (error) {
      setProblem(words(error));
    }
    onChanged();
    setAsking(false);
    setSaving(false);
  }

  return (
    <li className={cn(card, 'flex flex-col gap-3 p-4')}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 grow basis-52">
          <h3 className="font-bold">{tenant.name}</h3>
          <p className="text-sm text-ink-muted">
            {tenant.contactEmail} · {tenant.timezone} · {tenant.currency}
          </p>
          {active ? (
            <Link href={`/t/${tenant.slug}`} className="inline-flex min-h-11 items-center underline">
              /t/{tenant.slug}
            </Link>
          ) : (
            <p className="text-sm text-ink-muted">/t/{tenant.slug}</p>
          )}
        </div>
        <StatusBadge {...tenantStatus[tenant.status]} />
        <Button
          variant={active ? 'danger' : 'outline'}
          aria-label={`${active ? 'Suspend' : 'Reactivate'} ${tenant.name}`}
          disabled={saving || asking}
          onClick={() => (active ? setAsking(true) : void move('ACTIVE'))}
        >
          {active ? 'Suspend' : 'Reactivate'}
        </Button>
      </div>
      {asking && (
        <div className="flex flex-col gap-2 rounded-control border border-danger p-3">
          <p className="font-semibold">
            Suspend {tenant.name}? Its public pages close and everyone in it is signed out.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" disabled={saving} onClick={() => void move('SUSPENDED')}>
              Yes, suspend it
            </Button>
            <Button variant="outline" disabled={saving} onClick={() => setAsking(false)}>
              Keep it active
            </Button>
          </div>
        </div>
      )}
      {problem && <Problem>{problem}</Problem>}
    </li>
  );
}

export function TenantList() {
  const found = useLoad<{ tenants: TenantDto[] }>('/api/admin/tenants');
  const tenants = found.data?.tenants;
  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-2xl font-bold">Businesses</h1>
      {found.error ? <LoadFailure error={found.error} retry={found.reload} /> : null}
      {!tenants && !found.error && <Loading />}
      {tenants?.length === 0 && <p className="text-ink-muted">No businesses yet.</p>}
      <ul className="flex flex-col gap-3">
        {tenants?.map((tenant) => (
          <Tenant key={tenant.id} tenant={tenant} onChanged={found.reload} />
        ))}
      </ul>
      <TenantForm onCreated={found.reload} />
    </div>
  );
}
