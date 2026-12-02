import { createHash, randomBytes } from 'node:crypto';

// A fast digest is enough: the token is 256 random bits, so there is nothing to guess.
export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newRefreshToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashRefreshToken(token) };
}
