import { PasswordForm } from '@/components/dashboard/password-form';
import { SignedInAs } from '@/components/dashboard/signed-in-as';

export default function AccountPage() {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-bold">Account</h1>
      <SignedInAs />
      <PasswordForm />
    </div>
  );
}
