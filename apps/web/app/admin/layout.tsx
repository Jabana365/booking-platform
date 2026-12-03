import type { Metadata } from 'next';
import { AdminFrame } from '@/components/admin/frame';

export const metadata: Metadata = { title: 'Platform admin', robots: { index: false } };

export default function AdminLayout({ children }: LayoutProps<'/admin'>) {
  return <AdminFrame>{children}</AdminFrame>;
}
