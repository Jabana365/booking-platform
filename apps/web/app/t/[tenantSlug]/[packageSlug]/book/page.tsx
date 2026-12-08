import type { Metadata } from 'next';
import Link from '@/components/storefront/link';
import { redirect } from 'next/navigation';
import { BookingForm } from '@/components/storefront/booking-form';
import { buttonVariants } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { durationLabel, money, peopleLabel, whenLabel, zoneLabel } from '@/lib/format';
import { choose, withQuery } from '@/lib/picker';
import { getAvailability, getBusiness, getTour } from '@/lib/storefront';
import { cn } from '@/lib/utils';

type Props = PageProps<'/t/[tenantSlug]/[packageSlug]/book'>;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { tenantSlug, packageSlug } = await params;
  const [business, tour] = await Promise.all([
    getBusiness(tenantSlug),
    getTour(tenantSlug, packageSlug),
  ]);
  return { title: `Book ${tour.title} · ${business.name}`, robots: { index: false } };
}

export default async function BookPage({ params, searchParams }: Props) {
  const { tenantSlug, packageSlug } = await params;
  const query = await searchParams;
  const one = (name: string) => {
    const value = query[name];
    return typeof value === 'string' ? value : undefined;
  };
  const [business, tour] = await Promise.all([
    getBusiness(tenantSlug),
    getTour(tenantSlug, packageSlug),
  ]);
  // Read again: the places may have gone since the time was chosen.
  const availability = await getAvailability(tenantSlug, packageSlug, one('month'));
  const wished = { date: one('date'), slot: one('slot'), party: one('party') };
  const { date, slot, party } = choose(availability, business.timezone, wished);
  const home = `/t/${business.slug}`;
  const path = `${home}/${tour.slug}`;
  const picked = { month: availability.month, date: wished.date, party: wished.party };
  if (!slot || !date || String(party) !== wished.party) {
    redirect(withQuery(path, { ...picked, notice: 'taken' }));
  }
  const back = withQuery(path, { ...picked, slot: slot.id });
  return (
    <div className={cn(card, 'grid md:grid-cols-[1fr_2fr]')}>
      <div className="flex min-w-0 flex-col items-start gap-3 border-b border-line-soft p-4 sm:p-6 md:border-r md:border-b-0">
        <Link href={back} className={buttonVariants({ variant: 'quiet' })}>
          ← Change date or time
        </Link>
        <h1 className="text-2xl font-bold">{tour.title}</h1>
        <div>
          <p className="font-semibold">{whenLabel(slot.startsAt, business.timezone)}</p>
          <p className="text-ink-muted">
            {zoneLabel(business.timezone)}
            {tour.durationMinutes === null ? '' : ` · ${durationLabel(tour.durationMinutes)}`}
          </p>
        </div>
        <div>
          <p className="font-semibold">{peopleLabel(party)}</p>
          <p className="text-ink-muted">Total {money(tour.priceCents * party, business.currency)}</p>
        </div>
      </div>
      <div className="min-w-0 p-4 sm:p-6">
        <BookingForm
          // A form per time: what went wrong with one says nothing about another.
          key={slot.id}
          tenantSlug={business.slug}
          slotId={slot.id}
          partySize={party}
          backHref={withQuery(path, picked)}
          askHref={withQuery(`${home}/ask`, { tour: tour.slug })}
          paysOnline={business.paysOnline}
        />
      </div>
    </div>
  );
}
