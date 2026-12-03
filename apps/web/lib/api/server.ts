import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { loadWebEnv } from '../env';
import { visitorAddress } from '../visitor';

// For server rendering of public pages only: no cookie is sent and nothing is cached, so no
// answer is ever shared between visitors.
export async function publicGet<T>(path: string): Promise<T> {
  // Passed on, so the API limits the visitor and not the web server that reads for everyone.
  const visitor = visitorAddress((await headers()).get('x-forwarded-for'));
  const response = await fetch(loadWebEnv(process.env).apiUrl + path, {
    cache: 'no-store',
    headers: visitor ? { 'x-forwarded-for': visitor } : {},
  });
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`The API answered ${response.status} for a public page`);
  return (await response.json()) as T;
}
