import path from 'node:path';
import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'standalone',
  // The workspace root, so the standalone bundle includes dependencies hoisted above apps/web.
  outputFileTracingRoot: path.join(import.meta.dirname, '../..'),
  poweredByHeader: false,
  // Caddy compresses. Doing it here too would spend CPU in the busiest process.
  compress: false,
  // Otherwise `next dev` writes its own agent instruction file into the repository.
  agentRules: false,
  // The session cookies are SameSite=Strict. In development this gives web and API one origin, as
  // Caddy does elsewhere.
  rewrites: async () => {
    if (process.env.NODE_ENV !== 'development') return [];
    const api = process.env.API_INTERNAL_URL || 'http://localhost:4000';
    return [{ source: '/api/:path*', destination: `${api}/api/:path*` }];
  },
};

export default config;
