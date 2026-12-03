'use client';

import type { SessionUser, TenantDto } from '@booking/shared';
import { useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { LoadFailure } from '@/components/load-failure';
import { Loading } from '@/components/loading';
import { useLoad } from '@/lib/use-request';

interface Value {
  user: SessionUser;
  tenant: TenantDto;
  // Read the business again after changing it.
  reload: () => void;
}

const Session = createContext<Value | null>(null);

export function useSession(): Value {
  const session = useContext(Session);
  if (!session) throw new Error('This screen needs a signed-in member of a business');
  return session;
}

// Nothing is decided on the server: a visit that starts on another site sends no Strict cookies
// with the page itself, only with the requests the page then makes.
export function MemberSession({ children }: { children: ReactNode }) {
  const router = useRouter();
  const me = useLoad<{ user: SessionUser }>('/api/auth/me');
  const user = me.data?.user;
  const platform = user?.role === 'SUPER_ADMIN';
  const business = useLoad<{ tenant: TenantDto }>(user && !platform ? '/api/tenant' : null);
  useEffect(() => {
    if (platform) router.replace('/admin');
  }, [platform, router]);
  const failed = me.error ? me : business.error ? business : null;
  if (failed) {
    return (
      <main className="mx-auto max-w-xl p-5">
        <LoadFailure error={failed.error} retry={failed.reload} />
      </main>
    );
  }
  if (!user || !business.data) return <Loading />;
  return (
    <Session value={{ user, tenant: business.data.tenant, reload: business.reload }}>
      {children}
    </Session>
  );
}
