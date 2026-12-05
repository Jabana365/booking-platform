// Requests from the page to the API, which shares its origin.

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

// No answer arrived. `sent` says whether the request itself may have reached the API.
export class Unreachable extends Error {
  readonly sent: boolean;

  constructor(sent: boolean) {
    super('Could not reach the service. Check your connection and try again.');
    this.name = 'Unreachable';
    this.sent = sent;
  }
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function refusal(status: number, answer: unknown): ApiError {
  const { error } = (answer ?? {}) as { error?: { code?: unknown; message?: unknown } };
  const text = (value: unknown, otherwise: string) =>
    typeof value === 'string' ? value : otherwise;
  return new ApiError(
    status,
    text(error?.code, 'UNKNOWN'),
    text(error?.message, 'Something went wrong. Please try again.'),
  );
}

async function send(
  method: Method,
  path: string,
  body?: unknown,
  extra?: Record<string, string>,
): Promise<unknown> {
  const headers: Record<string, string> = { ...extra };
  if (body !== undefined) headers['content-type'] = 'application/json';
  let response: Response;
  let text: string;
  try {
    const init = { method, headers, body: body === undefined ? null : JSON.stringify(body) };
    response = await fetch(path, init);
    text = await response.text();
  } catch {
    throw new Unreachable(true);
  }
  const answer = parse(text);
  if (!response.ok) throw refusal(response.status, answer);
  // A success that cannot be read leaves the caller not knowing what happened.
  if (response.status !== 204 && answer === undefined) throw new Unreachable(true);
  return answer;
}

let token: Promise<string> | null = null;

function csrfToken(): Promise<string> {
  token ??= (send('GET', '/api/auth/csrf') as Promise<{ csrfToken: string }>).then(
    (answer) => answer.csrfToken,
    (error: unknown) => {
      token = null;
      if (error instanceof ApiError && error.status === 429) throw error;
      // Whatever went wrong, the write that wanted the token has not left.
      throw new Unreachable(false);
    },
  );
  return token;
}

const staleToken = (error: unknown) =>
  error instanceof ApiError && error.status === 403 && error.message === 'Invalid csrf token';

export async function api<T>(
  method: Method,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<T> {
  if (method === 'GET') return (await send(method, path, undefined, headers)) as T;
  const write = async () =>
    (await send(method, path, body, { ...headers, 'x-csrf-token': await csrfToken() })) as T;
  try {
    return await write();
  } catch (error) {
    if (!staleToken(error)) throw error;
    token = null;
    return write();
  }
}
