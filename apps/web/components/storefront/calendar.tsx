import type { PublicSlotDto } from '@booking/shared';
import Link from '@/components/storefront/link';
import { buttonVariants } from '@/components/ui/button';
import { addMonths, monthGrid } from '@/lib/calendar';
import { dateLabel } from '@/lib/format';
import { cn } from '@/lib/utils';

function Arrow({ label, sign, href }: { label: string; sign: string; href: string | null }) {
  const classes = buttonVariants({ variant: 'outline', className: 'size-11 px-0 text-lg' });
  return href === null ? (
    <button type="button" disabled aria-label={label} className={classes}>
      {sign}
    </button>
  ) : (
    <Link href={href} scroll={false} aria-label={label} className={classes}>
      {sign}
    </Link>
  );
}

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const cell = 'flex h-11 flex-col items-center justify-center rounded-control leading-tight';

export function Calendar({
  month,
  firstMonth,
  lastMonth,
  days,
  chosen,
  href,
}: {
  month: string;
  firstMonth: string | null;
  lastMonth: string | null;
  days: Map<string, PublicSlotDto[]>;
  chosen: string | null;
  href: (month: string, date?: string) => string;
}) {
  const { title, lead, length } = monthGrid(month);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-bold">{title}</h2>
        <div className="flex gap-2">
          <Arrow
            label="Previous month"
            sign="‹"
            href={firstMonth !== null && month > firstMonth ? href(addMonths(month, -1)) : null}
          />
          <Arrow
            label="Next month"
            sign="›"
            href={lastMonth !== null && month < lastMonth ? href(addMonths(month, 1)) : null}
          />
        </div>
      </div>
      <div aria-hidden className="grid grid-cols-7 gap-1 text-center text-xs text-ink-muted">
        {weekdays.map((name) => (
          <span key={name}>{name}</span>
        ))}
      </div>
      <ol className="grid grid-cols-7 gap-1">
        {Array.from({ length: lead }, (_, index) => (
          <li key={`before-${index}`} aria-hidden />
        ))}
        {Array.from({ length }, (_, index) => {
          const number = index + 1;
          const date = `${month}-${String(number).padStart(2, '0')}`;
          const slots = days.get(date);
          const open = slots?.some((slot) => slot.remaining > 0);
          return (
            <li key={date}>
              {slots === undefined ? (
                <span className={cn(cell, 'text-off-ink')}>{number}</span>
              ) : open ? (
                <Link
                  href={href(month, date)}
                  scroll={false}
                  aria-label={dateLabel(date)}
                  aria-current={date === chosen ? 'true' : undefined}
                  className={cn(
                    cell,
                    'font-semibold',
                    date === chosen ? 'bg-brand text-on-brand' : 'bg-line text-ink',
                  )}
                >
                  {number}
                </Link>
              ) : (
                <span
                  className={cn(cell, 'text-ink-muted', date === chosen && 'border border-field')}
                >
                  <span>{number}</span>
                  <span className="text-[11px]">Full</span>
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
