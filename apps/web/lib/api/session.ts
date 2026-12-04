import { api, ApiError, type Method } from './browser';

export class SignedOut extends Error {
  constructor() {
    super('Please sign in again.');
    this.name = 'SignedOut';
  }
}

const expired = (error: unknown) => error instanceof ApiError && error.status === 401;

// A request on behalf of whoever is signed in, renewing the session when it has run out.
export async function signedInRequest<T>(method: Method, path: string, body?: unknown): Promise<T> {
  // The answer, or null for "not signed in": the API refused before doing anything.
  const attempt = async () => {
    try {
      return { answer: await api<T>(method, path, body) };
    } catch (error) {
      if (expired(error)) return null;
      throw error;
    }
  };
  const first = await attempt();
  if (first) return first.answer;
  // One refresh at a time across every tab: a refused refresh clears the cookies of all of them.
  return navigator.locks.request('session', async () => {
    // Another tab may have renewed the session while this one waited.
    const waited = await attempt();
    if (waited) return waited.answer;
    try {
      await api('POST', '/api/auth/refresh');
    } catch (error) {
      if (!expired(error)) throw error;
    }
    const last = await attempt();
    if (last) return last.answer;
    throw new SignedOut();
  });
}
