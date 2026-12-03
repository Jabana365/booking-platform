'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api/browser';

export function SignOut({ className }: { className?: string }) {
  const [failed, setFailed] = useState(false);
  async function signOut() {
    setFailed(false);
    try {
      await api('POST', '/api/auth/logout');
    } catch {
      // Saying "signed out" while the session lives on would be worse than saying it failed.
      setFailed(true);
      return;
    }
    // A fresh document, so that nothing read while signed in stays in memory.
    location.assign('/login');
  }
  return (
    <Button variant="outline" className={className} onClick={() => void signOut()}>
      {failed ? 'Could not sign out. Try again' : 'Sign out'}
    </Button>
  );
}
