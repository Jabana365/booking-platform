// A stand-in for the network in these tests: each request is answered by the given function.
export interface Sent {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

export const answer = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });

export const refusal = (status: number, code: string, message: string) =>
  answer(status, { error: { code, message } });

export function fakeFetch(reply: (sent: Sent) => Response) {
  const sent: Sent[] = [];
  const fetch = (path: string, init: RequestInit) => {
    const request = {
      method: init.method ?? 'GET',
      path,
      headers: Object.fromEntries(new Headers(init.headers)),
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    };
    sent.push(request);
    return new Promise<Response>((resolve) => {
      resolve(reply(request));
    });
  };
  const paths = () => sent.map(({ method, path }) => `${method} ${path}`);
  return { fetch, sent, paths };
}
