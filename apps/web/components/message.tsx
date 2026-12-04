import type { ReactNode } from 'react';
import { card } from '@/components/ui/card';
import { cn } from '@/lib/utils';

// A whole screen that says one thing: nothing here, something failed, or it worked.
export function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className={cn(card, 'mx-auto mt-4 flex max-w-xl flex-col items-start gap-3 p-7')}>
      <h1 className="text-2xl font-bold">{title}</h1>
      {children}
    </div>
  );
}
