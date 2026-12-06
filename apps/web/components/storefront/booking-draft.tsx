'use client';

import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { requestKeys } from '@/lib/request-key';

const empty = { customerName: '', customerEmail: '', customerPhone: '', notes: '' };

function useDraft() {
  const [details, setDetails] = useState(empty);
  // Kept until a request has succeeded, whatever time is chosen meanwhile: after a lost answer,
  // sending again books only once, and asking for another time says the first one arrived.
  const keys = useRef(requestKeys(() => crypto.randomUUID()));
  return {
    details,
    set: (name: keyof typeof empty, value: string) => {
      keys.current.edited();
      setDetails((before) => ({ ...before, [name]: value }));
    },
    requestKey: (request: string) => keys.current.get(request),
    forgetKey: () => keys.current.forget(),
    sentToPay: (request: string) => keys.current.sentToPay(request),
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
