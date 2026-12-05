import type { Metadata } from 'next';
import Image from 'next/image';
import Link from '@/components/storefront/link';
import { buttonVariants } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { durationLabel, money } from '@/lib/format';
import { getBusiness, getTours, pageMetadata } from '@/lib/storefront';
import { cn } from '@/lib/utils';

type Props = PageProps<'/t/[tenantSlug]'>;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const business = await getBusiness((await params).tenantSlug);
  const text = `Choose a tour from ${business.name} and request your places.`;
  return pageMetadata(business, `/t/${business.slug}`, business.name, text);
}

export default async function ToursPage({ params }: Props) {
  const { tenantSlug } = await params;
  const [business, tours] = await Promise.all([getBusiness(tenantSlug), getTours(tenantSlug)]);
  return (
    <div className="flex flex-col gap-6 pt-4">
      <div>
        <h1 className="text-3xl font-bold sm:text-4xl">Choose a tour</h1>
        <p className="mt-2 text-ink-muted">
          {tours.length > 0
            ? 'Pick a tour, a date and a time.'
            : 'No tours are open for booking yet. Ask the business when they will be.'}
        </p>
      </div>
      <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {tours.map((tour) => (
          <li key={tour.slug} className={cn(card, 'flex flex-col overflow-hidden')}>
            {tour.photos[0] ? (
              <div className="relative aspect-[4/3] bg-off">
                <Image
                  src={tour.photos[0].url}
                  alt={tour.photos[0].description}
                  fill
                  unoptimized
                  sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
                  className="object-cover"
                />
              </div>
            ) : (
              <div aria-hidden className="h-2 bg-brand" />
            )}
            <div className="flex grow flex-col gap-3.5 p-5">
              <h2 className="text-xl font-bold">{tour.title}</h2>
              <p className="line-clamp-3 grow text-ink-muted">{tour.description}</p>
              <div className="flex flex-wrap items-baseline justify-between gap-3 border-t border-line pt-3.5">
                <span className="text-ink-muted">
                  {tour.durationMinutes === null ? '' : durationLabel(tour.durationMinutes)}
                </span>
                <span>
                  <strong className="text-xl">{money(tour.priceCents, business.currency)}</strong>{' '}
                  <span className="text-ink-muted">per person</span>
                </span>
              </div>
              <Link
                href={`/t/${business.slug}/${tour.slug}`}
                className={buttonVariants()}
                aria-label={`See dates for ${tour.title}`}
              >
                See dates
              </Link>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
