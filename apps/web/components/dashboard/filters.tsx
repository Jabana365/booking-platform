import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';
import type { Filter } from '@/lib/filters';
import { withQuery } from '@/lib/picker';
import { cn } from '@/lib/utils';

export function Filters({
  path,
  filters,
  chosen,
  keep,
  onPick,
}: {
  path: string;
  filters: readonly Filter[];
  chosen: Filter | null;
  // What else the address holds, which choosing a status does not throw away.
  keep?: Record<string, string>;
  onPick?: () => void;
}) {
  return (
    <nav aria-label="Filter by status">
      <ul className="flex flex-wrap gap-2">
        {filters.map((filter) => (
          <li key={filter.label}>
            <Link
              href={withQuery(path, { ...keep, ...filter.address })}
              scroll={false}
              onClick={onPick}
              aria-current={filter === chosen ? 'page' : undefined}
              className={buttonVariants({
                variant: 'outline',
                className: cn(
                  'rounded-full',
                  filter === chosen && 'border-ink bg-ink text-surface hover:bg-ink',
                ),
              })}
            >
              {filter.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
