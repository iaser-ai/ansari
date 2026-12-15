// The places a failure is reported at (#479). A place is a constant naming
// where a failure is answered or caught: a route and method, a route stage, or
// a shared helper. It is always a route pattern, never a path with its ids,
// and never built from request data, so the set is fixed and small.
//
// The one place built at run time is the uncaught path's, from the route
// pattern Next supplies; `uncaughtPlace` is the only producer of that type.

/** Every place the service's own code reports at. Each is added with the code that reports there. */
export const PLACES = Object.freeze({
  // Routes: the method and the route pattern.
  healthGet: 'GET /api/health',
  diagClientIpGet: 'GET /api/v2/_diag/client-ip',
  adminStatsGet: 'GET /api/v2/admin/stats',
  appCheckPost: 'POST /api/v2/app-check',
  feedbackPost: 'POST /api/v2/feedback',
  preferencesGet: 'GET /api/v2/preferences',
  preferencesPut: 'PUT /api/v2/preferences',
  requestPasswordResetPost: 'POST /api/v2/request_password_reset',
  resetPasswordPost: 'POST /api/v2/reset_password',
  usersLoginPost: 'POST /api/v2/users/login',
  usersLogoutPost: 'POST /api/v2/users/logout',
  usersMeGet: 'GET /api/v2/users/me',
  usersMeDelete: 'DELETE /api/v2/users/me',
  usersRefreshTokenPost: 'POST /api/v2/users/refresh_token',
  usersRegisterPost: 'POST /api/v2/users/register',

  // Shared: one place for every route that answers the same failure, so an
  // outage of what they share is one event in a window, not one per route.
  /** apps/auth could not answer a `/v2/users` layer call. */
  authService: 'auth-service',

  // Caught failures that answer no 5xx.
  /** The auth half of an account deletion failed; it is retried later. */
  accountDeleteAuthPending: 'account-delete auth-pending',
} as const satisfies Record<string, string>);

declare const uncaughtBrand: unique symbol;
/** The place of an error no handler caught: `uncaught <route pattern>`. */
export type UncaughtPlace = string & { readonly [uncaughtBrand]: true };

export type Place = (typeof PLACES)[keyof typeof PLACES] | UncaughtPlace;

/** A route pattern as Next supplies it: a leading `/`, no query, no fragment, no white space. */
const ROUTE_PATTERN = /^\/[^?#\s]{0,199}$/;

const UNKNOWN_ROUTE = 'uncaught (unknown route)';

/**
 * The place of an error that escaped the handler of `routePath`. Anything that
 * is not a route pattern (a path with a query, a value of another type) gives
 * the one constant place for an unknown route.
 */
export function uncaughtPlace(routePath: unknown): UncaughtPlace {
  const place = typeof routePath === 'string' && ROUTE_PATTERN.test(routePath) ? `uncaught ${routePath}` : UNKNOWN_ROUTE;
  return place as UncaughtPlace;
}
