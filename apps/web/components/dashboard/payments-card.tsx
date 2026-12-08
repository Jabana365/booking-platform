'use client';

import type { StripeConnectionDto } from '@booking/shared';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { LoadFailure, words } from '@/components/load-failure';
import { Loading } from '@/components/loading';
import { Problem } from '@/components/problem';
import { Button } from '@/components/ui/button';
import { card } from '@/components/ui/card';
import { ApiError } from '@/lib/api/browser';
import { connectionLabel } from '@/lib/payments';
import { useRequest } from '@/lib/use-request';
import { cn } from '@/lib/utils';

type Read = { stripe: StripeConnectionDto } | { error: unknown };

// The site answers 503 when it has no Stripe keys at all: nothing an owner can change.
const notSetUp = (error: unknown) =>
  error instanceof ApiError && error.status === 503 && error.message === 'Payments are not set up';

export function PaymentsCard() {
  const request = useRequest();
  const router = useRouter();
  const [read, setRead] = useState<Read>();
  const [round, setRound] = useState(0);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    // Back from Stripe: Stripe is asked how onboarding went, once, and the address forgets it.
    const back = new URLSearchParams(location.search).get('stripe') === 'return';
    let wanted = true;
    const asked = back
      ? request<{ stripe: StripeConnectionDto }>('POST', '/api/tenant/stripe/refresh')
      : request<{ stripe: StripeConnectionDto }>('GET', '/api/tenant/stripe');
    asked.then(
      ({ stripe }) => wanted && setRead({ stripe }),
      (error: unknown) => wanted && setRead({ error }),
    );
    if (back) router.replace('/dashboard/settings', { scroll: false });
    return () => {
      wanted = false;
    };
  }, [request, router, round]);

  const connect = useCallback(async () => {
    setSending(true);
    setProblem('');
    try {
      const { url } = await request<{ url: string }>('POST', '/api/tenant/stripe/connect');
      window.location.assign(url);
    } catch (error) {
      setProblem(words(error));
      setSending(false);
    }
  }, [request]);

  let body;
  if (read === undefined) {
    body = <Loading />;
  } else if ('error' in read) {
    body = notSetUp(read.error) ? (
      <p className="text-ink-muted">Payments are not set up on this site.</p>
    ) : (
      <LoadFailure error={read.error} retry={() => setRound((before) => before + 1)} />
    );
  } else {
    const { stripe } = read;
    body = (
      <>
        <p className="font-semibold">{connectionLabel(stripe)}</p>
        <p className="text-ink-muted">
          {stripe.chargesEnabled
            ? 'Visitors pay when they book, into your own Stripe account. Cancelling a paid booking refunds it.'
            : 'Connect your own Stripe account, and visitors pay when they book instead of sending a request.'}
        </p>
        {problem && <Problem>{problem}</Problem>}
        {!stripe.chargesEnabled && (
          <Button disabled={sending} onClick={() => void connect()} className="self-start">
            {stripe.connected ? 'Continue onboarding' : 'Connect Stripe'}
          </Button>
        )}
      </>
    );
  }

  return (
    <section className={cn(card, 'flex flex-col gap-3 p-5')} aria-labelledby="payments-title">
      <h2 id="payments-title" className="text-xl font-bold">
        Payments
      </h2>
      {body}
    </section>
  );
}
