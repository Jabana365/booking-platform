'use client';

import { INQUIRY_STATUSES, type InquiryDto, type InquiryStatus } from '@booking/shared';
import { useSearchParams } from 'next/navigation';
import { useCallback, useState } from 'react';
import { FilterBar } from '@/components/dashboard/filter-bar';
import { Filters } from '@/components/dashboard/filters';
import { useSession } from '@/components/dashboard/session';
import { inquiryStatus, StatusBadge } from '@/components/dashboard/status-badge';
import { LoadFailure, words } from '@/components/load-failure';
import { Loading } from '@/components/loading';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { chosenFilter, inquiryFilters, inquiryRefinements, toQuery } from '@/lib/filters';
import { whenLabel, zoneLabel } from '@/lib/format';
import { withQuery } from '@/lib/picker';
import { useRefinements } from '@/lib/use-refinements';
import { useRequest } from '@/lib/use-request';
import { usePages } from '@/lib/use-pages';
import { cn } from '@/lib/utils';

interface InquiryPage {
  inquiries: InquiryDto[];
  nextCursor: string | null;
}

const moves: Record<InquiryStatus, string> = {
  NEW: 'Mark as new',
  IN_PROGRESS: 'Mark in progress',
  CLOSED: 'Close',
};

function Inquiry({
  inquiry,
  zone,
  onMove,
}: {
  inquiry: InquiryDto;
  zone: string;
  onMove: (to: InquiryStatus) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const contact = 'inline-flex min-h-11 items-center underline';
  async function move(to: InquiryStatus) {
    setSaving(true);
    await onMove(to);
    setSaving(false);
  }
  return (
    <li className={cn(card, 'flex flex-col gap-2 p-4')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 text-lg font-bold">{inquiry.name ?? 'Details erased'}</h2>
        <StatusBadge {...inquiryStatus[inquiry.status]} />
      </div>
      <p className="text-sm text-ink-muted">
        {inquiry.packageTitle ?? 'General question'} · {whenLabel(inquiry.createdAt, zone)}
      </p>
      {inquiry.message && <p className="whitespace-pre-line">{inquiry.message}</p>}
      <div className="flex flex-wrap gap-x-5">
        {inquiry.email && (
          <a className={contact} href={`mailto:${inquiry.email}`}>
            {inquiry.email}
          </a>
        )}
        {inquiry.phone && (
          <a className={contact} href={`tel:${inquiry.phone}`}>
            {inquiry.phone}
          </a>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {INQUIRY_STATUSES.filter((status) => status !== inquiry.status).map((status) => (
          <Button
            key={status}
            variant="outline"
            disabled={saving}
            onClick={() => void move(status)}
          >
            {moves[status]}
          </Button>
        ))}
      </div>
    </li>
  );
}

export function InquiryList() {
  const { tenant } = useSession();
  const request = useRequest();
  const filter = chosenFilter(inquiryFilters, useSearchParams());
  const refinements = useRefinements(inquiryRefinements);
  const [problem, setProblem] = useState('');
  const read = useCallback(
    (cursor: string | null) =>
      request<InquiryPage>(
        'GET',
        withQuery('/api/tenant/inquiries', {
          ...filter.query,
          ...toQuery(refinements),
          cursor: cursor ?? undefined,
        }),
      ),
    [request, filter, refinements],
  );
  const list = usePages(read);
  const rows = list.pages?.flatMap((page) => page.inquiries);

  async function move(id: string, status: InquiryStatus) {
    setProblem('');
    try {
      await request('PATCH', `/api/tenant/inquiries/${id}`, { status });
    } catch (error) {
      // Held here: the inquiry may leave the filtered list when it is read again.
      setProblem(words(error));
    }
    list.reload();
  }

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div>
        <h1 className="text-2xl font-bold">Inquiries</h1>
        <p className="text-sm text-ink-muted">Newest first · {zoneLabel(tenant.timezone)}</p>
      </div>
      <Filters
        path="/dashboard/inquiries"
        filters={inquiryFilters}
        chosen={filter}
        keep={refinements}
        onPick={() => setProblem('')}
      />
      <FilterBar path="/dashboard/inquiries" kind="inquiries" />
      {problem && <Problem>{problem}</Problem>}
      {list.error ? <LoadFailure error={list.error} retry={list.reload} /> : null}
      {!rows && !list.error && <Loading />}
      {rows?.length === 0 && (
        <p className="text-ink-muted">
          {Object.keys(refinements).length > 0
            ? 'No inquiries match these filters.'
            : filter.label === 'All'
              ? 'No inquiries yet.'
              : 'No inquiries with this status.'}
        </p>
      )}
      <ul className="flex flex-col gap-3">
        {rows?.map((inquiry) => (
          <Inquiry
            key={inquiry.id}
            inquiry={inquiry}
            zone={tenant.timezone}
            onMove={(status) => move(inquiry.id, status)}
          />
        ))}
      </ul>
      {list.hasMore && (
        <Button variant="outline" disabled={list.busy} onClick={list.more}>
          Show older inquiries
        </Button>
      )}
    </div>
  );
}
