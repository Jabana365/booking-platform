import type { Metadata } from 'next';
import Link from '@/components/storefront/link';
import { Calendar } from '@/components/storefront/calendar';
import { Gallery } from '@/components/storefront/gallery';
import { Party } from '@/components/storefront/party';
import { SummaryBar } from '@/components/storefront/summary-bar';
import { Times } from '@/components/storefront/times';
import { buttonVariants } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { byDay, monthGrid } from '@/lib/calendar';
import { dateLabel, durationLabel, money, peopleLabel, whenLabel, zoneLabel } from '@/lib/format';
import { choose, partyMax, withQuery } from '@/lib/picker';
import { getAvailability, getBusiness, getTour, pageMetadata } from '@/lib/storefront';

type Props = PageProps<'/t/[tenantSlug]/[packageSlug]'>;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { tenantSlug, packageSlug } = await params;
  const [business, tour] = await Promise.all([
    getBusiness(tenantSlug),
    getTour(tenantSlug, packageSlug),
  ]);
  const path = `/t/${business.slug}/${tour.slug}`;
  return pageMetadata(business, path, `${tour.title} · ${business.name}`, tour.description);
}

export default async function TourPage({ params, searchParams }: Props) {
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
  const availability = await getAvailability(tenantSlug, packageSlug, one('month'));
  const { month } = availability;
  const zone = business.timezone;
  const days = byDay(availability.slots, zone);
  const wished = { date: one('date'), slot: one('slot'), party: one('party') };
  const { date, slot, party, lowered } = choose(availability, zone, wished);
  const home = `/t/${business.slug}`;
  const path = `${home}/${tour.slug}`;
  // The party travels as asked for, so that a time with few places does not shrink it for good.
  const here = (values: Record<string, string | number | undefined>) =>
    withQuery(path, { month, party: wished.party, ...values });

  return (
    <section className={card}>
      {one('notice') === 'taken' && (
        <p role="status" className="border-b border-line-soft p-4 font-semibold sm:px-5">
          That time can no longer take your party. Please choose again.
        </p>
      )}
      {/* The bar sits outside the grid: inside a grid row of its own it could not stick. */}
      <div className="grid md:grid-cols-[1.4fr_1fr] lg:grid-cols-[1fr_1.4fr_1fr]">
        <div className="flex min-w-0 flex-col items-start gap-3 p-4 sm:p-5 md:col-span-2 lg:col-span-1">
          <Link href={home} className={buttonVariants({ variant: 'quiet' })}>
            ← All tours
          </Link>
          <h1 className="text-3xl font-bold">{tour.title}</h1>
          <Gallery photos={tour.photos} title={tour.title} />
          <p>
            <strong className="text-xl">{money(tour.priceCents, business.currency)}</strong>{' '}
            <span className="text-ink-muted">
              per person
              {tour.durationMinutes === null ? '' : ` · ${durationLabel(tour.durationMinutes)}`}
            </span>
          </p>
          <p className="whitespace-pre-line text-ink-soft">{tour.description}</p>
          <Link
            href={withQuery(`${home}/ask`, { tour: tour.slug })}
            className={buttonVariants({ variant: 'outline' })}
          >
            Ask about this tour
          </Link>
        </div>
        {availability.firstMonth === null ? (
          <p className="border-t border-line-soft p-5 text-ink-muted md:col-span-2 lg:col-span-2 lg:border-t-0 lg:border-l">
            No dates are open for this tour yet. Ask the business when it runs next.
          </p>
        ) : (
          <>
            <div className="min-w-0 border-t border-line-soft px-2 py-4 sm:p-5 lg:border-t-0 lg:border-l">
              <Calendar
                month={month}
                firstMonth={availability.firstMonth}
                lastMonth={availability.lastMonth}
                days={days}
                chosen={date}
                href={(month, date) => here({ month, date })}
              />
            </div>
            <div className="flex min-w-0 flex-col gap-2.5 border-t border-line-soft p-4 sm:p-5 md:border-l lg:border-t-0">
              {date === null ? (
                <p className="text-ink-muted">
                  {days.size === 0
                    ? `No dates in ${monthGrid(month).title}. Use the arrows to see other months.`
                    : 'Every date in this month is full. Use the arrows to see other months.'}
                </p>
              ) : (
                <>
                  <div>
                    <h2 className="font-bold">{dateLabel(date)}</h2>
                    <p className="text-sm text-ink-muted">{zoneLabel(zone)}</p>
                  </div>
                  <Times
                    slots={days.get(date) ?? []}
                    chosen={slot?.id ?? null}
                    zone={zone}
                    href={(id) => here({ date, slot: id })}
                  />
                  <Party
                    party={party}
                    max={partyMax(slot)}
                    onlyLeft={slot && lowered ? slot.remaining : null}
                    href={(next) => here({ date, slot: slot?.id, party: next })}
                  />
                </>
              )}
            </div>
          </>
        )}
      </div>
      {availability.firstMonth !== null && (
        <SummaryBar
          chosen={
            slot && {
              total: money(tour.priceCents * party, business.currency),
              summary: `${peopleLabel(party)} · ${whenLabel(slot.startsAt, zone)}`,
              href: withQuery(`${path}/book`, {
                month,
                date: date ?? undefined,
                slot: slot.id,
                party,
              }),
            }
          }
        />
      )}
    </section>
  );
}
