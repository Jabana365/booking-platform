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
  href,
}: {
  party: number;
  max: number;
  href: (party: number) => string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-t border-line-soft pt-3">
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
