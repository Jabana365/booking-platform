import { PasswordForm } from '@/components/dashboard/password-form';

export default function AccountPage() {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-bold">Account</h1>
      <PasswordForm />
    </div>
  );
}
