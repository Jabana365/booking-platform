import type { Metadata } from 'next';
import { InquiryForm } from '@/components/storefront/inquiry-form';
import { getBusiness, getTours, pageMetadata } from '@/lib/storefront';

type Props = PageProps<'/t/[tenantSlug]/ask'>;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const business = await getBusiness((await params).tenantSlug);
  const text = `Send ${business.name} a question about their tours.`;
  return pageMetadata(business, `/t/${business.slug}/ask`, `Ask ${business.name}`, text);
}

export default async function AskPage({ params, searchParams }: Props) {
  const { tenantSlug } = await params;
  const [business, tours] = await Promise.all([getBusiness(tenantSlug), getTours(tenantSlug)]);
  const { tour } = await searchParams;
  return (
    <InquiryForm
      tenantSlug={business.slug}
      business={business.name}
      tours={tours.map(({ slug, title }) => ({ slug, title }))}
      about={tours.some(({ slug }) => slug === tour) ? String(tour) : ''}
    />
  );
}
