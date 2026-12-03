import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answer, fakeFetch, refusal } from './fake';

let session: typeof import('./session');

beforeEach(async () => {
  vi.resetModules();
  session = await import('./session');
});
afterEach(() => vi.unstubAllGlobals());

// An API whose access has run out until somebody refreshes it.
type Outcome = 'restores' | 'refused' | 'refused-but-restored';

function api({ onRefresh = (): Outcome => 'restores' } = {}) {
  let signedIn = false;
  const net = fakeFetch(({ path }) => {
    if (path === '/api/auth/csrf') return answer(200, { csrfToken: 't' });
    if (path === '/api/auth/refresh') {
      const outcome = onRefresh();
      signedIn = outcome !== 'refused';
      return outcome === 'restores'
        ? answer(200, { user: {} })
        : refusal(401, 'UNAUTHORIZED', 'Authentication required');
    }
    if (signedIn) return answer(200, { path });
    return refusal(401, 'UNAUTHORIZED', 'Authentication required');
  });
  const names: string[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  // One holder at a time, in the order asked, as the browser's own locks do.
  const request = (name: string, work: () => Promise<unknown>) => {
    names.push(name);
    const done = queue.then(work);
    queue = done.catch(() => undefined);
    return done;
  };
  vi.stubGlobal('fetch', net.fetch);
  vi.stubGlobal('navigator', { locks: { request } });
  const refreshes = () => net.paths().filter((path) => path === 'POST /api/auth/refresh').length;
  return { ...net, names, refreshes };
}

describe('signedInRequest', () => {
  it('refreshes an expired session and repeats the request', async () => {
    const net = api();

    expect(await session.signedInRequest('GET', '/api/tenant')).toEqual({ path: '/api/tenant' });

    expect(net.refreshes()).toBe(1);
    expect(net.names).toEqual(['session']);
  });

  it('refreshes once for two requests that expired together', async () => {
    const net = api();

    const answers = await Promise.all([
      session.signedInRequest('GET', '/api/one'),
      session.signedInRequest('GET', '/api/two'),
    ]);

    expect(answers).toEqual([{ path: '/api/one' }, { path: '/api/two' }]);
    expect(net.refreshes()).toBe(1);
  });

  it('is not signed out when a refused refresh turns out to have been beaten', async () => {
    api({ onRefresh: () => 'refused-but-restored' });

    expect(await session.signedInRequest('GET', '/api/one')).toEqual({ path: '/api/one' });
  });

  it('is signed out when the refresh is refused and the request still fails', async () => {
    const net = api({ onRefresh: () => 'refused' });

    await expect(session.signedInRequest('GET', '/api/one')).rejects.toBeInstanceOf(
      session.SignedOut,
    );
    expect(net.refreshes()).toBe(1);
  });

  it('is not signed out when the refresh cannot be made', async () => {
    api({
      onRefresh: () => {
        throw new TypeError('fetch failed');
      },
    });

    await expect(session.signedInRequest('GET', '/api/one')).rejects.toMatchObject({ sent: true });
  });

  it('leaves other refusals alone', async () => {
    const net = fakeFetch(() => refusal(404, 'NOT_FOUND', 'Booking not found'));
    vi.stubGlobal('fetch', net.fetch);

    await expect(session.signedInRequest('GET', '/api/one')).rejects.toMatchObject({ status: 404 });
    expect(net.paths()).toEqual(['GET /api/one']);
  });
});
