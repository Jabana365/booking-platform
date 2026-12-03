'use client';

import StorefrontError from './[tenantSlug]/error';

// A segment's error screen does not cover its own layout, and the layout is what reads the
// business: with the API down, this is the screen that shows.
export default function BusinessError(props: { retry: () => void }) {
  return (
    <main className="px-3 py-10">
      <StorefrontError {...props} />
    </main>
  );
}
