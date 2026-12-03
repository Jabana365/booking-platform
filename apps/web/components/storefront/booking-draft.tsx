'use client';

import { createContext, useContext, useRef, useState, type ReactNode } from 'react';

const empty = { customerName: '', customerEmail: '', customerPhone: '', notes: '' };

function useDraft() {
  const [details, setDetails] = useState(empty);
  // One key for each time asked for, kept until its request has succeeded: sending again after a
  // lost answer then books only once.
  const keys = useRef(new Map<string, string>());
  return {
    details,
    set: (name: keyof typeof empty, value: string) =>
      setDetails((before) => ({ ...before, [name]: value })),
    keyFor: (slotId: string) => {
      const key = keys.current.get(slotId) ?? crypto.randomUUID();
      keys.current.set(slotId, key);
      return key;
    },
    forgetKey: (slotId: string) => keys.current.delete(slotId),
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
