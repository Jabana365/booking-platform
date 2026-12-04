'use client';

import { useSession } from '@/components/dashboard/session';

export function SignedInAs() {
  const { user } = useSession();
  const role = user.role === 'TENANT_OWNER' ? 'owner' : 'staff';
  return (
    <p className="text-ink-muted">
      Signed in as {user.name}, {role}, with {user.email}.
    </p>
  );
}
