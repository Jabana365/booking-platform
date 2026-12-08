'use client';

import { PaymentsCard } from '@/components/dashboard/payments-card';
import { ProfileForm } from '@/components/dashboard/profile-form';
import { useSession } from '@/components/dashboard/session';
import { StaffList } from '@/components/dashboard/staff-list';

export function Settings() {
  const { user } = useSession();
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-bold">Settings</h1>
      {user.role === 'TENANT_OWNER' ? (
        <div className="grid items-start gap-5 lg:grid-cols-2">
          <div className="flex flex-col gap-5">
            <ProfileForm />
            <PaymentsCard />
          </div>
          <StaffList />
        </div>
      ) : (
        // The API refuses staff as well; this only says why there is nothing here.
        <p className="text-ink-muted">Only the owner of the business can change its settings.</p>
      )}
    </div>
  );
}
