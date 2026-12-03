import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export const buttonVariants = cva(
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-control border px-4 text-center font-semibold disabled:cursor-not-allowed disabled:border-line disabled:bg-off disabled:text-off-ink',
  {
    variants: {
      variant: {
        primary: 'border-transparent bg-brand text-on-brand hover:brightness-95',
        outline: 'border-line-strong bg-surface text-ink hover:bg-page',
        danger: 'border-danger bg-surface text-danger hover:bg-page',
        quiet: 'border-transparent px-0 text-ink-muted hover:text-ink',
      },
      size: { default: '', large: 'min-h-12 px-6' },
    },
    defaultVariants: { variant: 'primary', size: 'default' },
  },
);

type ButtonProps = ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

export function Button({ className, variant, size, asChild, type, ...props }: ButtonProps) {
  const Component = asChild ? Slot.Root : 'button';
  return (
    <Component
      className={cn(buttonVariants({ variant, size }), className)}
      // A button inside a form submits it unless told otherwise.
      type={asChild ? undefined : (type ?? 'button')}
      {...props}
    />
  );
}
