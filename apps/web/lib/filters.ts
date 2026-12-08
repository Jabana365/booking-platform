import { bookingPaymentFilterSchema, dayParamSchema, idParamsSchema } from '@booking/shared';

export interface Filter {
  label: string;
  // What the page's address says, and what the API is asked for.
  address: Record<string, string>;
  query: Record<string, string>;
}

type Filters = readonly [Filter, ...Filter[]];

const byStatus = (status: string, label: string): Filter => ({
  label,
  address: { status },
  query: { status },
});
const all: Filter = { label: 'All', address: {}, query: {} };

export const bookingFilters: Filters = [
  all,
  byStatus('PENDING', 'Pending'),
  byStatus('AWAITING_PAYMENT', 'Awaiting payment'),
  byStatus('CONFIRMED', 'Confirmed'),
  byStatus('COMPLETED', 'Completed'),
  byStatus('CANCELLED', 'Cancelled'),
  {
    label: 'To complete',
    address: { view: 'to-complete' },
    query: { status: 'CONFIRMED', started: 'true' },
  },
];

export const inquiryFilters: Filters = [
  all,
  byStatus('NEW', 'New'),
  byStatus('IN_PROGRESS', 'In progress'),
  byStatus('CLOSED', 'Closed'),
];

export function chosenFilter(filters: Filters, params: Pick<URLSearchParams, 'get'>): Filter {
  const named = ({ address }: Filter) =>
    Object.entries(address).every(([name, value]) => params.get(name) === value);
  // "All" names nothing, so it is the last resort.
  return filters.findLast(named) ?? filters[0];
}

// What narrows a list further than its status chips do. They live in the page's address, and an
// address is only a wish: whatever it names that is not valid is dropped, never shown as an error.
export type RefinementName = 'tour' | 'payment' | 'from' | 'to';
export type Refinements = Partial<Record<RefinementName, string>>;

export const bookingRefinements: readonly RefinementName[] = ['tour', 'payment', 'from', 'to'];
export const inquiryRefinements: readonly RefinementName[] = ['tour', 'from', 'to'];

const valid: Record<RefinementName, (value: string) => boolean> = {
  tour: (value) => idParamsSchema.safeParse({ id: value }).success,
  payment: (value) => bookingPaymentFilterSchema.safeParse(value).success,
  from: (value) => dayParamSchema.safeParse(value).success,
  to: (value) => dayParamSchema.safeParse(value).success,
};

export function refinementsOf(
  params: Pick<URLSearchParams, 'get'>,
  names: readonly RefinementName[],
): Refinements {
  const found: Refinements = {};
  for (const name of names) {
    const value = params.get(name);
    if (value !== null && valid[name](value)) found[name] = value;
  }
  // Days run the wrong way round: the API would refuse them, so neither is used.
  if (found.from !== undefined && found.to !== undefined && found.from > found.to) {
    delete found.from;
    delete found.to;
  }
  return found;
}

// What the API is asked for: it calls a tour by its package.
export function toQuery({ tour, ...rest }: Refinements): Record<string, string> {
  return { ...rest, ...(tour !== undefined && { packageId: tour }) };
}
