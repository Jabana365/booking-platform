export interface WebEnv {
  // Where server code reaches the API.
  apiUrl: string;
  // The address people type, for canonical and sharing links.
  appOrigin: string;
}

const local = { API_INTERNAL_URL: 'http://localhost:4000', APP_ORIGIN: 'http://localhost:3000' };
type Name = keyof typeof local;

function origin(value: string): string | null {
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol)) return null;
  return url.pathname === '/' && !url.search && !url.hash ? url.origin : null;
}

export function loadWebEnv(source: Record<string, string | undefined>): WebEnv {
  const wrong: Name[] = [];
  const read = (name: Name) => {
    const given = source[name] || (source.NODE_ENV === 'production' ? '' : local[name]);
    const address = origin(given);
    if (address === null) wrong.push(name);
    return address ?? '';
  };
  const env = { apiUrl: read('API_INTERNAL_URL'), appOrigin: read('APP_ORIGIN') };
  // Names only: a value pasted into the wrong variable may be a secret.
  if (wrong.length > 0) {
    throw new Error(`Set these to an address such as https://example.com: ${wrong.join(', ')}`);
  }
  return env;
}
