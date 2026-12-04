import type { Role } from '@booking/shared';

export const homeFor = (role: Role) => (role === 'SUPER_ADMIN' ? '/admin' : '/dashboard');

const here = 'http://here.invalid';

// Where to go after signing in. The wish comes from the address bar, so only a page of this
// site that the role may open is honoured.
export function safeNext(wish: string | null, role: Role): string {
  const home = homeFor(role);
  // Read as the browser would read it, which folds dots, backslashes and stray tabs.
  const url = wish?.startsWith('/') ? URL.parse(wish, here) : null;
  if (!url || url.origin !== here) return home;
  const inside = url.pathname === home || url.pathname.startsWith(`${home}/`);
  return inside ? url.pathname + url.search : home;
}
