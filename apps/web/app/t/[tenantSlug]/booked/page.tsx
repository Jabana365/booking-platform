import type { Metadata } from 'next';
import { Confirmation } from '@/components/storefront/confirmation';
import { getBusiness } from '@/lib/storefront';

export const metadata: Metadata = { title: 'Booking request', robots: { index: false } };

export default async function BookedPage({
  params,
  searchParams,
}: PageProps<'/t/[tenantSlug]/booked'>) {
  const business = await getBusiness((await params).tenantSlug);
  // Stripe sends a visitor back with ?paid= once they have paid, and without it when they leave.
  const paid = (await searchParams).paid !== undefined;
  return (
    <Confirmation
      tenantSlug={business.slug}
      business={business.name}
      zone={business.timezone}
      paid={paid}
    />
  );
}
