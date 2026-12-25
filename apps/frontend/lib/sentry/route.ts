/**
 * The page a failure happened on, as a pattern and never as an address: a
 * shared thread's id opens the thread, and a query can carry a token (#468).
 * Every screen under `app/` has an entry; `route.test.ts` fails without one.
 */
export const ROUTES = [
  '/',
  '/about',
  '/chat/[id]',
  '/delete-account',
  '/forgot-password',
  '/login',
  '/privacy',
  '/register',
  '/reset-password',
  '/share/[id]',
  '/terms',
] as const;

export type Route = (typeof ROUTES)[number] | 'unknown';

const segments = (path: string) => path.split('/').filter(Boolean);

/** The pattern of a path, or `unknown`. The path must come without its query. */
export function routePattern(path: string): Route {
  const parts = segments(path);
  const found = ROUTES.find((route) => {
    const pattern = segments(route);
    return (
      pattern.length === parts.length &&
      pattern.every((part, index) => part.startsWith('[') || part === parts[index])
    );
  });
  return found ?? 'unknown';
}
