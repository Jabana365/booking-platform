import { randomInt } from 'node:crypto';

// Without 0, 1, I, L, O and U, so that a customer can read it out over the phone.
const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const LENGTH = 8;

export function newReference(): string {
  return Array.from({ length: LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}
