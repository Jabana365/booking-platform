import { notFound } from 'next/navigation';
import { loadWebEnv } from '../env';

// For server rendering of public pages only: no cookie is sent and nothing is cached, so no
// answer is ever shared between visitors.
export async function publicGet<T>(path: string): Promise<T> {
  const response = await fetch(loadWebEnv(process.env).apiUrl + path, { cache: 'no-store' });
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`The API answered ${response.status} for a public page`);
  return (await response.json()) as T;
}
