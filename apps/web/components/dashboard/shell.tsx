'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { CSSProperties, ReactNode } from 'react';
import { useSession } from '@/components/dashboard/session';
import { SignOut } from '@/components/dashboard/sign-out';
import { brandColours } from '@/lib/brand';
import { cn } from '@/lib/utils';

const tabs = [
  { href: '/dashboard', label: 'Today and upcoming' },
  { href: '/dashboard/bookings', label: 'Bookings' },
  { href: '/dashboard/inquiries', label: 'Inquiries' },
  { href: '/dashboard/tours', label: 'Tours and dates' },
  { href: '/dashboard/settings', label: 'Settings', ownerOnly: true },
  { href: '/dashboard/account', label: 'Account' },
];

const tabClasses =
  'flex min-h-11 items-center rounded-control border border-current/40 px-3.5 font-semibold';

export function Shell({ children }: { children: ReactNode }) {
  const { user, tenant } = useSession();
  const path = usePathname();
  const { brand, onBrand } = brandColours(tenant.brandColor);
  // Set as properties, which the content policy allows without a style element.
  const colours = { '--brand': brand, '--on-brand': onBrand } as CSSProperties;
  const owner = user.role === 'TENANT_OWNER';
  return (
    <div style={colours}>
      <header className="bg-brand text-on-brand [&_:focus-visible]:outline-on-brand">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-3 py-2 sm:px-5">
          <strong className="mr-2 font-display text-lg">{tenant.name}</strong>
          <nav aria-label="Dashboard" className="flex grow flex-wrap gap-1.5">
            {tabs
              .filter((tab) => owner || !tab.ownerOnly)
              .map((tab) => (
                <Link
                  key={tab.href}
                  href={tab.href}
                  aria-current={path === tab.href ? 'page' : undefined}
                  className={cn(
                    tabClasses,
                    path === tab.href && 'border-surface bg-surface text-ink',
                  )}
                >
                  {tab.label}
                </Link>
              ))}
          </nav>
          <span className="text-sm">
            {user.name}, {owner ? 'owner' : 'staff'}
          </span>
          <SignOut />
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-3 pt-4 pb-10 sm:px-5">{children}</main>
    </div>
  );
}
