import {
  availabilityQuerySchema,
  publicPackageParamsSchema,
  tenantSlugParamsSchema,
  type AvailabilityDto,
  type PublicPackageDto,
  type StorefrontDto,
} from '@booking/shared';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { publicGet } from './api/server';

// Server side. The slugs in an address are whatever somebody typed, so only well-formed ones are
// ever put into the API's address.
export const getBusiness = cache(async (tenantSlug: string) => {
  if (!tenantSlugParamsSchema.safeParse({ tenantSlug }).success) notFound();
  const { storefront } = await publicGet<{ storefront: StorefrontDto }>(`/api/t/${tenantSlug}`);
  return storefront;
});

export const getTours = cache(async (tenantSlug: string) => {
  await getBusiness(tenantSlug);
  const url = `/api/t/${tenantSlug}/packages`;
  return (await publicGet<{ packages: PublicPackageDto[] }>(url)).packages;
});

function tourUrl(tenantSlug: string, packageSlug: string): string {
  if (!publicPackageParamsSchema.safeParse({ tenantSlug, packageSlug }).success) notFound();
  return `/api/t/${tenantSlug}/packages/${packageSlug}`;
}

export const getTour = cache(async (tenantSlug: string, packageSlug: string) => {
  const url = tourUrl(tenantSlug, packageSlug);
  return (await publicGet<{ package: PublicPackageDto }>(url)).package;
});

export function getAvailability(tenantSlug: string, packageSlug: string, month?: string) {
  // A month nobody could ask for is treated as no month: the API then picks one.
  const asked = availabilityQuerySchema.safeParse({ month }).success ? month : undefined;
  const query = asked === undefined ? '' : `?month=${asked}`;
  return publicGet<AvailabilityDto>(`${tourUrl(tenantSlug, packageSlug)}/availability${query}`);
}

export function pageMetadata(
  business: StorefrontDto,
  path: string,
  title: string,
  text: string,
): Metadata {
  const description = text.replace(/\s+/g, ' ').trim().slice(0, 160);
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: { title, description, url: path, siteName: business.name, type: 'website' },
  };
}
