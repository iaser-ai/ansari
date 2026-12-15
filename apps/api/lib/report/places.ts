// The places a failure is reported at (#479). A place is a constant naming
// where a failure is answered or caught: a route and method, a route stage, or
// a shared helper. It is always a route pattern, never a path with its ids,
// and never built from request data, so the set is fixed and small.
//
// The one place built at run time is the uncaught path's, from the route
// pattern Next supplies; `uncaughtPlace` is the only producer of that type.

/** Every place the service's own code reports at. Each is added with the code that reports there. */
export const PLACES = Object.freeze({} as const satisfies Record<string, string>);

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
