'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './api/browser';

// A list read a page at a time. A new `read` is a new list. Whatever was asked for first is
// thrown away when something newer has been asked for since.
export function usePages<Page extends { nextCursor: string | null }>(
  read: (cursor: string | null) => Promise<Page>,
) {
  const [state, setState] = useState<{ read: typeof read; pages: Page[]; error?: unknown }>();
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const current = state?.read === read ? state : undefined;
  const pages = current?.pages ?? [];
  const cursor = pages.at(-1)?.nextCursor ?? null;

  // Reads from the beginning, as many pages as are asked for.
  const start = useCallback(
    async (count: number) => {
      const turn = ++latest.current;
      const found: Page[] = [];
      try {
        let next: string | null = null;
        do {
          const page: Page = await read(next);
          found.push(page);
          next = page.nextCursor;
        } while (next !== null && found.length < count);
        if (turn === latest.current) setState({ read, pages: found });
      } catch (error) {
        if (turn !== latest.current) return;
        // What was on screen stays there beside the error.
        setState((before) => ({ read, pages: before?.read === read ? before.pages : [], error }));
      }
    },
    [read],
  );

  useEffect(() => {
    void start(1);
  }, [start]);

  async function more() {
    if (cursor === null || busy) return;
    setBusy(true);
    // Not a turn of its own: a reload still on its way must not be thrown away.
    const turn = latest.current;
    try {
      const page = await read(cursor);
      if (turn !== latest.current) return;
      setState((before) =>
        before?.read === read && before.pages.at(-1)?.nextCursor === cursor
          ? { read, pages: [...before.pages, page] }
          : before,
      );
    } catch (error) {
      if (turn !== latest.current) return;
      // The row the cursor names has been deleted since: only a fresh list makes sense.
      if (error instanceof ApiError && error.message === 'Unknown cursor') await start(1);
      else setState((before) => (before?.read === read ? { ...before, error } : before));
    } finally {
      setBusy(false);
    }
  }

  return {
    pages: pages.length > 0 ? pages : undefined,
    error: current?.error,
    hasMore: cursor !== null,
    busy,
    more: () => void more(),
    reload: useCallback(() => void start(Math.max(pages.length, 1)), [start, pages.length]),
  };
}
