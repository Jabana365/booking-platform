import Link from '@/components/storefront/link';
import { buttonVariants } from '@/components/ui/button';

function Step({ label, sign, href }: { label: string; sign: string; href: string | null }) {
  const classes = buttonVariants({ variant: 'outline', className: 'size-11 px-0 text-xl' });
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

export function Party({
  party,
  max,
  onlyLeft,
  href,
}: {
  party: number;
  max: number;
  // Said when the chosen time could not take the party wished for: how many it can.
  onlyLeft: number | null;
  href: (party: number) => string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-3">
      {onlyLeft !== null && (
        <p role="status" className="w-full text-sm font-semibold">
          {onlyLeft === 1 ? 'Only 1 place is' : `Only ${onlyLeft} places are`} left at this time.
        </p>
      )}
      <span className="font-semibold">People</span>
      <div className="flex items-center gap-2.5">
        <Step label="One person fewer" sign="−" href={party > 1 ? href(party - 1) : null} />
        <strong className="min-w-8 text-center" aria-live="polite">
          {party}
        </strong>
        <Step label="One person more" sign="+" href={party < max ? href(party + 1) : null} />
      </div>
    </div>
  );
}
