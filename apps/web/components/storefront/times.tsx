import type { PublicSlotDto } from '@booking/shared';
import Link from '@/components/storefront/link';
import { timeLabel } from '@/lib/format';
import { cn } from '@/lib/utils';

const row = 'flex min-h-12 items-center justify-between gap-3 rounded-control border-2 px-3.5';

export function Times({
  slots,
  chosen,
  zone,
  href,
}: {
  slots: PublicSlotDto[];
  chosen: string | null;
  zone: string;
  href: (slot: string) => string;
}) {
  return (
    <ul className="flex flex-col gap-2.5">
      {slots.map((slot) => (
        <li key={slot.id}>
          {slot.remaining > 0 ? (
            <Link
              href={href(slot.id)}
              scroll={false}
              aria-current={slot.id === chosen ? 'true' : undefined}
              className={cn(
                row,
                slot.id === chosen
                  ? 'border-ink bg-brand text-on-brand'
                  : 'border-line-strong bg-surface',
              )}
            >
              <strong>{timeLabel(slot.startsAt, zone)}</strong>
              <span className="text-sm">
                {slot.remaining === 1 ? '1 place left' : `${slot.remaining} places left`}
              </span>
            </Link>
          ) : (
            <span className={cn(row, 'border-line bg-off text-off-ink')}>
              <strong>{timeLabel(slot.startsAt, zone)}</strong>
              <span className="text-sm">Full</span>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
