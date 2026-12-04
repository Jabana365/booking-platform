'use client';

import { Message } from '@/components/message';
import { Button } from '@/components/ui/button';

export default function StorefrontError({ retry }: { retry: () => void }) {
  return (
    <Message title="This page could not be loaded">
      <p className="text-ink-muted">The service may be busy. Please try again in a moment.</p>
      <Button onClick={retry}>Try again</Button>
    </Message>
  );
}
