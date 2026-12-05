import { NextResponse, type NextRequest } from 'next/server';
import { contentSecurityPolicy } from './lib/csp';

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV === 'development', {
    media: process.env.MEDIA_BASE_URL,
    upload: process.env.PHOTOS_UPLOAD_ENDPOINT || process.env.PHOTOS_ENDPOINT,
  });
  const headers = new Headers(request.headers);
  // Next reads the nonce out of the request's policy and puts it on the scripts it renders.
  headers.set('content-security-policy', policy);
  headers.set('x-nonce', nonce);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', policy);
  return response;
}

// Pages only: Caddy sends /api/ to the API, which sets its own headers.
export const config = { matcher: ['/((?!api/|_next/static|_next/image|favicon.ico).*)'] };
