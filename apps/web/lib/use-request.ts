'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { Method } from './api/browser';
import { SignedOut, signedInRequest } from './api/session';
import { withQuery } from './picker';

// signedInRequest, with the way to the sign-in page when nobody is signed in any more.
export function useRequest() {
  const router = useRouter();
  return useCallback(
    async <T>(method: Method, path: string, body?: unknown): Promise<T> => {
      try {
        return await signedInRequest<T>(method, path, body);
      } catch (error) {
        if (error instanceof SignedOut) {
          router.replace(withQuery('/login', { next: location.pathname + location.search }));
        }
        throw error;
      }
    },
    [router],
  );
}

// Reads one address of the API. While it is read again, what was there stays on screen.
export function useLoad<T>(path: string | null) {
  const request = useRequest();
  const [read, setRead] = useState<{ path: string; data?: T; error?: unknown }>();
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (path === null) return;
    // An answer that arrives after the address has changed is of no interest.
    let wanted = true;
    request<T>('GET', path).then(
      (data) => wanted && setRead({ path, data }),
      (error: unknown) => wanted && setRead({ path, error }),
    );
    return () => {
      wanted = false;
    };
  }, [path, round, request]);
  const current = read && read.path === path ? read : undefined;
  const reload = useCallback(() => setRound((before) => before + 1), []);
  return { data: current?.data, error: current?.error, reload };
}
