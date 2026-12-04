import type { ComponentProps } from 'react';
import { fieldClasses } from '@/components/ui/input';
import { cn } from '@/lib/utils';

// The browser's own list: it is already right on a phone and with a keyboard.
export function Select({ className, ...props }: ComponentProps<'select'>) {
  return <select className={cn(fieldClasses, className)} {...props} />;
}
