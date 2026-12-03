import { headers } from 'next/headers';
import Link from '@/components/storefront/link';
import { buttonVariants } from '@/components/ui/button';
import { brandStyle } from '@/lib/brand';
import { getBusiness } from '@/lib/storefront';

const monogram = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join('')
    .toUpperCase();

export default async function StorefrontLayout({
  children,
  params,
}: LayoutProps<'/t/[tenantSlug]'>) {
  const business = await getBusiness((await params).tenantSlug);
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const home = `/t/${business.slug}`;
  return (
    <>
      <style nonce={nonce}>{brandStyle(business.brandColor)}</style>
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-3 py-2 sm:px-5">
          <Link href={home} className="flex min-h-11 min-w-0 items-center gap-2.5">
            <span
              aria-hidden
              className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand font-display font-bold text-on-brand"
            >
              {monogram(business.name)}
            </span>
            <span className="font-display text-lg font-bold">{business.name}</span>
          </Link>
          <Link href={`${home}/ask`} className={buttonVariants({ variant: 'outline' })}>
            Ask a question
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-3 pt-4 pb-10 sm:px-5">{children}</main>
    </>
  );
}
