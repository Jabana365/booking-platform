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
