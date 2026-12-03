import type { BookingStatus } from '@booking/shared';
import { cn } from '@/lib/utils';

export const bookingStatus: Record<BookingStatus, { label: string; classes: string }> = {
  PENDING: { label: 'Pending', classes: 'border-pending-line bg-pending text-pending-ink' },
  CONFIRMED: { label: 'Confirmed', classes: 'border-confirmed bg-confirmed text-confirmed-ink' },
  COMPLETED: { label: 'Completed', classes: 'border-completed bg-completed text-completed-ink' },
  CANCELLED: {
    label: 'Cancelled',
    classes: 'border-cancelled-ink bg-cancelled text-cancelled-ink',
  },
};

export function StatusBadge({ label, classes }: { label: string; classes: string }) {
  return (
    <span
      className={cn(
        'inline-block rounded-full border px-2.5 py-0.5 text-sm font-semibold whitespace-nowrap',
        classes,
      )}
    >
      {label}
    </span>
  );
}
