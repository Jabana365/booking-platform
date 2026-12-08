// Scripts and styles run only with this response's nonce. Style attributes stay allowed because
// Next and React set some; they cannot run script.
// Only an http(s) origin: anything else could add directives to the policy.
function originOf(address: string | undefined): string[] {
  const url = address === undefined ? null : URL.parse(address);
  return url && ['http:', 'https:'].includes(url.protocol) ? [url.origin] : [];
}

// Photos are read from MEDIA_BASE_URL and uploaded straight to storage, both from the browser.
export function contentSecurityPolicy(
  nonce: string,
  dev: boolean,
  photos: { media?: string; upload?: string } = {},
): string {
  const directives: [string, ...string[]][] = [
    ['default-src', "'self'"],
    [
      'script-src',
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      // The development server evaluates code to rebuild error stacks.
      ...(dev ? ["'unsafe-eval'"] : []),
    ],
    ['style-src', "'self'", dev ? "'unsafe-inline'" : `'nonce-${nonce}'`],
    ['style-src-attr', "'unsafe-inline'"],
    ['img-src', "'self'", 'data:', ...originOf(photos.media)],
    ['font-src', "'self'"],
    ['connect-src', "'self'", ...originOf(photos.upload), ...(dev ? ['ws:'] : [])],
    ['object-src', "'none'"],
    ['base-uri', "'self'"],
    ['form-action', "'self'"],
    ['frame-ancestors', "'none'"],
  ];
  return directives.map((directive) => directive.join(' ')).join('; ');
}
