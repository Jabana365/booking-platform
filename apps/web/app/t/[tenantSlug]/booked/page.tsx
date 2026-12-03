import type { Metadata } from 'next';
import { Confirmation } from '@/components/storefront/confirmation';
import { getBusiness } from '@/lib/storefront';

export const metadata: Metadata = { title: 'Booking request', robots: { index: false } };

export default async function BookedPage({ params }: PageProps<'/t/[tenantSlug]/booked'>) {
  const business = await getBusiness((await params).tenantSlug);
  return (
    <Confirmation tenantSlug={business.slug} business={business.name} zone={business.timezone} />
  );
}
