import type { ReactNode } from 'react';

// Something went wrong with what the reader just did.
export function Problem({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="rounded-control border border-danger bg-surface p-3.5 text-danger">
      {children}
    </div>
  );
}
