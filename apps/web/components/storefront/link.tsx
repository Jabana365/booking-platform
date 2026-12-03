import NextLink from 'next/link';
import type { ComponentProps } from 'react';

// The storefront's link. Next otherwise reads every link in view ahead of time, and each such read
// of a storefront page costs the API two requests: one look at a month of days would use up most of
// what a visitor, and a business, may ask in a minute.
export default function Link(props: ComponentProps<typeof NextLink>) {
  return <NextLink {...props} prefetch={false} />;
}
