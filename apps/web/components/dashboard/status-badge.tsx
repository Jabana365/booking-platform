import type { BookingStatus, InquiryStatus, TenantStatus } from '@booking/shared';
import { cn } from '@/lib/utils';

export const bookingStatus: Record<BookingStatus, { label: string; classes: string }> = {
  PENDING: { label: 'Pending', classes: 'border-pending-line bg-pending text-pending-ink' },
  AWAITING_PAYMENT: {
    label: 'Awaiting payment',
    classes: 'border-pending-line bg-pending text-pending-ink',
  },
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

export const inquiryStatus: Record<InquiryStatus, { label: string; classes: string }> = {
  NEW: { label: 'New', classes: bookingStatus.PENDING.classes },
  IN_PROGRESS: { label: 'In progress', classes: bookingStatus.CONFIRMED.classes },
  CLOSED: { label: 'Closed', classes: bookingStatus.COMPLETED.classes },
};

export const tourStatus = {
  published: { label: 'Published', classes: bookingStatus.CONFIRMED.classes },
  hidden: { label: 'Hidden', classes: bookingStatus.COMPLETED.classes },
};

export const staffStatus = {
  disabled: { label: 'Disabled', classes: bookingStatus.CANCELLED.classes },
};

export const tenantStatus: Record<TenantStatus, { label: string; classes: string }> = {
  ACTIVE: { label: 'Active', classes: bookingStatus.CONFIRMED.classes },
  SUSPENDED: { label: 'Suspended', classes: bookingStatus.CANCELLED.classes },
};
