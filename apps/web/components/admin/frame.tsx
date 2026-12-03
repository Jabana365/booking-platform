'use client';

import type { SessionUser } from '@booking/shared';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { SignOut } from '@/components/dashboard/sign-out';
import { LoadFailure } from '@/components/load-failure';
import { Loading } from '@/components/loading';
import { buttonVariants } from '@/components/ui/button';
import { useLoad } from '@/lib/use-request';
import { cn } from '@/lib/utils';

const pages = [
  { href: '/admin', label: 'Businesses' },
  { href: '/admin/account', label: 'Account' },
];

// For the platform's own people. The API checks the role on every request; this is only the door.
export function AdminFrame({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const me = useLoad<{ user: SessionUser }>('/api/auth/me');
  const user = me.data?.user;
  const member = user !== undefined && user.role !== 'SUPER_ADMIN';
  useEffect(() => {
    if (member) router.replace('/dashboard');
  }, [member, router]);
  if (me.error) {
    return (
      <main className="mx-auto max-w-xl p-5">
        <LoadFailure error={me.error} retry={me.reload} />
      </main>
    );
  }
  if (!user || member) return <Loading />;
  return (
    <>
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-3 px-3 py-2 sm:px-5">
          <strong className="font-display text-lg">Platform admin</strong>
          <nav aria-label="Platform" className="flex grow flex-wrap gap-1.5">
            {pages.map((page) => (
              <Link
                key={page.href}
                href={page.href}
                aria-current={path === page.href ? 'page' : undefined}
                className={cn(
                  buttonVariants({ variant: 'quiet' }),
                  'px-2',
                  path === page.href && 'underline underline-offset-4',
                )}
              >
                {page.label}
              </Link>
            ))}
          </nav>
          <span className="text-sm text-ink-muted">{user.email}</span>
          <SignOut />
        </div>
      </header>
      <main className="mx-auto max-w-4xl px-3 pt-4 pb-10 sm:px-5">{children}</main>
    </>
  );
}
