import type { AvailabilityDto, PublicSlotDto } from '@booking/shared';
import { byDay } from './calendar';

export interface Choice {
  date: string | null;
  slot: PublicSlotDto | null;
  party: number;
  // The chosen time has fewer places than the party that was wished for.
  lowered: boolean;
}

// The largest party the API takes.
const MOST = 100;

export const partyMax = (slot: PublicSlotDto | null) => Math.min(slot?.remaining ?? MOST, MOST);

// What the tour page shows as chosen. The address is only a wish: anything it names that is gone
// or full by now is dropped.
export function choose(
  availability: AvailabilityDto,
  zone: string,
  wish: { date?: string | undefined; slot?: string | undefined; party?: string | undefined },
): Choice {
  const days = byDay(availability.slots, zone);
  const open = (slot: PublicSlotDto) => slot.remaining > 0;
  const firstOpen = [...days].find(([, slots]) => slots.some(open))?.[0] ?? null;
  const date = wish.date !== undefined && days.has(wish.date) ? wish.date : firstOpen;
  const slot = (date !== null ? days.get(date) : undefined)?.find(
    (slot) => slot.id === wish.slot && open(slot),
  );
  const asked = /^\d+$/.test(wish.party ?? '') ? Number(wish.party) : 2;
  return {
    date,
    slot: slot ?? null,
    party: Math.min(Math.max(asked, 1), partyMax(slot ?? null)),
    lowered: slot !== undefined && asked > slot.remaining,
  };
}

export function withQuery(path: string, values: Record<string, string | number | undefined>) {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined) query.set(name, String(value));
  }
  return query.size > 0 ? `${path}?${query}` : path;
}
