import { BookingDraftProvider } from '@/components/storefront/booking-draft';

export default function TourLayout({ children }: LayoutProps<'/t/[tenantSlug]/[packageSlug]'>) {
  return <BookingDraftProvider>{children}</BookingDraftProvider>;
}
