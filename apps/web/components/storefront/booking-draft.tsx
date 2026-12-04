'use client';

import { createContext, useContext, useRef, useState, type ReactNode } from 'react';

const empty = { customerName: '', customerEmail: '', customerPhone: '', notes: '' };

function useDraft() {
  const [details, setDetails] = useState(empty);
  // Kept until a request has succeeded, whatever time is chosen meanwhile: after a lost answer,
  // sending again books only once, and asking for another time says the first one arrived.
  const key = useRef<string | null>(null);
  return {
    details,
    set: (name: keyof typeof empty, value: string) =>
      setDetails((before) => ({ ...before, [name]: value })),
    requestKey: () => (key.current ??= crypto.randomUUID()),
    forgetKey: () => {
      key.current = null;
    },
  };
}

const Draft = createContext<ReturnType<typeof useDraft> | null>(null);

// Keeps what a visitor has typed while they go back to pick another time. In memory only:
// personal details are never put in an address or stored in the browser.
export function BookingDraftProvider({ children }: { children: ReactNode }) {
  return <Draft value={useDraft()}>{children}</Draft>;
}

export function useBookingDraft() {
  const draft = useContext(Draft);
  if (!draft) throw new Error('The booking form needs its draft provider');
  return draft;
}
