'use client';

import { useSearchParams } from 'next/navigation';
import { useMemo } from 'react';
import { refinementsOf, type RefinementName, type Refinements } from './filters';

// What the address narrows the list by. The same object for as long as it narrows it the same way,
// so that opening a booking, which changes the address too, does not read the list again.
export function useRefinements(names: readonly RefinementName[]): Refinements {
  const params = useSearchParams();
  const key = JSON.stringify(refinementsOf(params, names));
  return useMemo(() => JSON.parse(key) as Refinements, [key]);
}
