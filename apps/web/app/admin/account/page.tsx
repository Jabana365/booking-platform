import { PasswordForm } from '@/components/dashboard/password-form';

export default function AdminAccountPage() {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-bold">Your account</h1>
      <PasswordForm />
    </div>
  );
}
