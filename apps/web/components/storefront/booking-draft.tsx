'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';

const empty = { customerName: '', customerEmail: '', customerPhone: '', notes: '' };

function useDraft() {
  const [details, setDetails] = useState(empty);
  // The time whose request may or may not have arrived: it is not offered for sending again.
  const [unsure, setUnsure] = useState<string | null>(null);
  return {
    details,
    set: (name: keyof typeof empty, value: string) =>
      setDetails((before) => ({ ...before, [name]: value })),
    unsure,
    setUnsure,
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
