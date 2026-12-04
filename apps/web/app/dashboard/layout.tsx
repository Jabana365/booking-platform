import type { Metadata } from 'next';
import { MemberSession } from '@/components/dashboard/session';
import { Shell } from '@/components/dashboard/shell';

export const metadata: Metadata = { title: 'Dashboard', robots: { index: false } };

export default function DashboardLayout({ children }: LayoutProps<'/dashboard'>) {
  return (
    <MemberSession>
      <Shell>{children}</Shell>
    </MemberSession>
  );
}
