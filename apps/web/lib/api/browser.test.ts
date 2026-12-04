import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answer, fakeFetch, refusal, type Sent } from './fake';

let client: typeof import('./browser');

// A fresh module each time: the CSRF token is remembered between requests.
beforeEach(async () => {
  vi.resetModules();
  client = await import('./browser');
});
afterEach(() => vi.unstubAllGlobals());

function network(reply: (sent: Sent) => Response) {
  let issued = 0;
  const net = fakeFetch((sent) =>
    sent.path === '/api/auth/csrf' ? answer(200, { csrfToken: `t${(issued += 1)}` }) : reply(sent),
  );
  vi.stubGlobal('fetch', net.fetch);
  return net;
}

const stale = () => refusal(403, 'FORBIDDEN', 'Invalid csrf token');
const failureOf = (work: Promise<unknown>) =>
  work.then(
    () => expect.fail('should have failed'),
    (error: unknown) => error,
  );

describe('api', () => {
  it('reads without a CSRF token', async () => {
    const net = network(() => answer(200, { storefront: 1 }));

    expect(await client.api('GET', '/api/t/x')).toEqual({ storefront: 1 });

    expect(net.paths()).toEqual(['GET /api/t/x']);
    expect(net.sent[0]?.headers).toEqual({});
  });

  it('fetches the token once for several writes', async () => {
    const net = network(() => answer(201, { ok: true }));

    await Promise.all([client.api('POST', '/api/a', { n: 1 }), client.api('PATCH', '/api/b', {})]);
    await client.api('DELETE', '/api/c');

    expect(net.paths().filter((path) => path.endsWith('csrf'))).toHaveLength(1);
    expect(net.sent.at(1)).toEqual({
      method: 'POST',
      path: '/api/a',
      headers: { 'content-type': 'application/json', 'x-csrf-token': 't1' },
      body: { n: 1 },
    });
    // Nothing to send, so nothing is declared: the API refuses an empty JSON body.
    expect(net.sent.at(-1)?.headers).toEqual({ 'x-csrf-token': 't1' });
  });

  it('fetches a new token for a stale one and tries once more', async () => {
    const net = network((sent) => (sent.headers['x-csrf-token'] === 't1' ? stale() : answer(204)));

    expect(await client.api('POST', '/api/a')).toBeUndefined();

    expect(net.paths()).toEqual([
      'GET /api/auth/csrf',
      'POST /api/a',
      'GET /api/auth/csrf',
      'POST /api/a',
    ]);
  });

  it('sends the extra headers of a call on every try of it', async () => {
    const net = network((sent) => (sent.headers['x-csrf-token'] === 't1' ? stale() : answer(204)));

    await client.api('POST', '/api/a', { n: 1 }, { 'idempotency-key': 'k' });

    const writes = net.sent.filter((sent) => sent.method === 'POST');
    expect(writes.map((sent) => sent.headers['idempotency-key'])).toEqual(['k', 'k']);
  });

  it('gives up when the new token is refused too', async () => {
    const net = network(stale);

    expect(await failureOf(client.api('POST', '/api/a'))).toMatchObject({ status: 403 });
    expect(net.paths().filter((path) => path === 'POST /api/a')).toHaveLength(2);
  });

  it('does not repeat a write refused for another reason', async () => {
    const net = network(() => refusal(403, 'FORBIDDEN', 'Origin not allowed'));

    const error = await failureOf(client.api('POST', '/api/a'));

    expect(error).toBeInstanceOf(client.ApiError);
    expect(error).toMatchObject({ status: 403, code: 'FORBIDDEN', message: 'Origin not allowed' });
    expect(net.paths()).toEqual(['GET /api/auth/csrf', 'POST /api/a']);
  });

  it('reports an error without the usual body by its status', async () => {
    network(() => new Response('<html>Bad gateway</html>', { status: 502 }));

    expect(await failureOf(client.api('POST', '/api/a'))).toMatchObject({
      status: 502,
      code: 'UNKNOWN',
    });
  });

  it.each([
    [
      'the connection drops',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
    ['a success arrives cut off', () => new Response('{"booking":', { status: 201 })],
  ])('says the outcome is unknown when %s', async (_case, reply) => {
    network(reply);

    const error = await failureOf(client.api('POST', '/api/a'));

    expect(error).toBeInstanceOf(client.Unreachable);
    expect(error).toMatchObject({ sent: true });
  });

  it.each([
    [
      'cannot be reached',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
    ['answers with an error', () => new Response('', { status: 502 })],
  ])('says a write never left when the token %s', async (_case, reply) => {
    const net = fakeFetch(reply);
    vi.stubGlobal('fetch', net.fetch);

    const error = await failureOf(client.api('POST', '/api/a'));

    expect(error).toBeInstanceOf(client.Unreachable);
    expect(error).toMatchObject({ sent: false });
    expect(net.paths()).toEqual(['GET /api/auth/csrf']);
    // A failure is not remembered.
    await failureOf(client.api('POST', '/api/a'));
    expect(net.paths()).toHaveLength(2);
  });

  it('passes on being told to slow down while fetching the token', async () => {
    vi.stubGlobal('fetch', fakeFetch(() => refusal(429, 'RATE_LIMITED', 'Too many')).fetch);

    expect(await failureOf(client.api('POST', '/api/a'))).toMatchObject({ status: 429 });
  });
});
