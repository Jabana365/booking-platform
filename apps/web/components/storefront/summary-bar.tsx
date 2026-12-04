import Link from '@/components/storefront/link';
import { Button, buttonVariants } from '@/components/ui/button';

// Stays at the bottom of the window while the calendar and times scroll.
export function SummaryBar({
  chosen,
}: {
  chosen: { total: string; summary: string; href: string } | null;
}) {
  const action = 'w-full sm:w-60';
  return (
    <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 rounded-b-card border-t border-line bg-surface px-3 py-3 sm:px-5">
      <div aria-live="polite">
        {chosen ? (
          <>
            <strong className="text-xl">{chosen.total}</strong>{' '}
            <span className="text-ink-muted">{chosen.summary}</span>
          </>
        ) : (
          <span className="text-ink-muted">Choose a time to continue.</span>
        )}
      </div>
      {chosen ? (
        <Link href={chosen.href} className={buttonVariants({ size: 'large', className: action })}>
          Continue
        </Link>
      ) : (
        <Button size="large" disabled className={action}>
          Continue
        </Button>
      )}
    </div>
  );
}
