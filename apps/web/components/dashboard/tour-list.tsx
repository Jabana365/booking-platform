'use client';

import { idParamsSchema, type PackageDto } from '@booking/shared';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { DateList } from '@/components/dashboard/date-list';
import { useSession } from '@/components/dashboard/session';
import { StatusBadge, tourStatus } from '@/components/dashboard/status-badge';
import { TourForm } from '@/components/dashboard/tour-form';
import { TourPhotos } from '@/components/dashboard/tour-photos';
import { LoadFailure, words } from '@/components/load-failure';
import { Loading } from '@/components/loading';
import { Problem } from '@/components/problem';
import { Button, buttonVariants } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { durationLabel, money } from '@/lib/format';
import { withQuery } from '@/lib/picker';
import { useLoad, useRequest } from '@/lib/use-request';
import { cn } from '@/lib/utils';

const path = '/dashboard/tours';
const badge = (tour: PackageDto) => tourStatus[tour.isPublished ? 'published' : 'hidden'];

function Tour({ tour, onChanged }: { tour: PackageDto; onChanged: () => void }) {
  const { tenant, user } = useSession();
  const request = useRequest();
  const owner = user.role === 'TENANT_OWNER';
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');

  async function publish(isPublished: boolean) {
    setSaving(true);
    setProblem('');
    try {
      await request('PATCH', `/api/tenant/packages/${tour.id}`, { isPublished });
    } catch (error) {
      setProblem(words(error));
    }
    onChanged();
    setSaving(false);
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      {editing ? (
        <TourForm
          tour={tour}
          onCancel={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            onChanged();
          }}
        />
      ) : (
        <section className={cn(card, 'flex flex-col gap-3 p-4')}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="min-w-0 text-xl font-bold">{tour.title}</h2>
            <StatusBadge {...badge(tour)} />
          </div>
          <p className="font-semibold">
            {money(tour.priceCents, tenant.currency)} per person
            {tour.durationMinutes !== null && ` · ${durationLabel(tour.durationMinutes)}`}
          </p>
          <p className="whitespace-pre-line text-ink-soft">{tour.description}</p>
          {problem && <Problem>{problem}</Problem>}
          <div className="flex flex-wrap gap-2">
            {owner && (
              <>
                <Button disabled={saving} onClick={() => void publish(!tour.isPublished)}>
                  {tour.isPublished ? 'Hide from visitors' : 'Publish'}
                </Button>
                <Button variant="outline" onClick={() => setEditing(true)}>
                  Edit
                </Button>
              </>
            )}
            {tour.isPublished && (
              <Link
                href={`/t/${tenant.slug}/${tour.slug}`}
                className={buttonVariants({ variant: 'outline' })}
              >
                View public page
              </Link>
            )}
          </div>
        </section>
      )}
      {owner && <TourPhotos tour={tour} onChanged={onChanged} />}
      <DateList tourId={tour.id} />
    </div>
  );
}

export function TourList() {
  const { user } = useSession();
  const router = useRouter();
  const owner = user.role === 'TENANT_OWNER';
  const wanted = useSearchParams().get('tour');
  const found = useLoad<{ packages: PackageDto[] }>('/api/tenant/packages');
  const tours = found.data?.packages;
  const adding = owner && wanted === 'new';
  const id = idParamsSchema.safeParse({ id: wanted }).success ? wanted : null;
  const tour = adding ? undefined : (tours?.find((one) => one.id === id) ?? tours?.[0]);

  // On a phone the chosen tour is below the list.
  const chosen = useRef<HTMLDivElement>(null);
  const shown = wanted === null ? undefined : adding ? 'new' : tour?.id;
  useEffect(() => {
    if (shown && !matchMedia('(min-width: 1024px)').matches) {
      chosen.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [shown]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Tours and dates</h1>
        {owner && (
          <Link href={withQuery(path, { tour: 'new' })} scroll={false} className={buttonVariants()}>
            New tour
          </Link>
        )}
      </div>
      {found.error ? <LoadFailure error={found.error} retry={found.reload} /> : null}
      {!tours && !found.error && <Loading />}
      {tours && (
        <div className="grid items-start gap-5 lg:grid-cols-[18rem_1fr]">
          {tours.length === 0 ? (
            <p className="text-ink-muted">
              No tours yet.{!owner && ' The owner of the business adds them.'}
            </p>
          ) : (
            <ul className={cn(card, 'overflow-hidden')}>
              {tours.map((one) => (
                <li key={one.id} className="border-t border-line-soft first:border-t-0">
                  <Link
                    href={withQuery(path, { tour: one.id })}
                    scroll={false}
                    aria-current={one === tour ? 'true' : undefined}
                    className={cn(
                      'flex min-h-12 items-center justify-between gap-3 px-4 py-3',
                      one === tour ? 'bg-line' : 'hover:bg-page',
                    )}
                  >
                    <strong className="min-w-0">{one.title}</strong>
                    <StatusBadge {...badge(one)} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <div ref={chosen} className="min-w-0">
            {adding ? (
              <TourForm
                onCancel={() => router.replace(path, { scroll: false })}
                onSaved={(saved) => {
                  found.reload();
                  router.replace(withQuery(path, { tour: saved.id }), { scroll: false });
                }}
              />
            ) : (
              tour && <Tour key={tour.id} tour={tour} onChanged={found.reload} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
