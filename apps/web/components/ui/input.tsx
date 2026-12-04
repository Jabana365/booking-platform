import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export const fieldClasses =
  'min-h-11 w-full rounded-control border border-field bg-surface px-3 text-base text-ink disabled:bg-off disabled:text-off-ink aria-invalid:border-danger';

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cn(fieldClasses, className)} {...props} />;
}
