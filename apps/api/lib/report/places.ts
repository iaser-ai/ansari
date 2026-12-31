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
  termsAcceptanceGet: 'GET /api/v2/terms/acceptance',
  termsAcceptancePost: 'POST /api/v2/terms/acceptance',
  usersLoginPost: 'POST /api/v2/users/login',
  usersLogoutPost: 'POST /api/v2/users/logout',
  usersMeGet: 'GET /api/v2/users/me',
  usersMeDelete: 'DELETE /api/v2/users/me',
  usersRefreshTokenPost: 'POST /api/v2/users/refresh_token',
  usersRegisterPost: 'POST /api/v2/users/register',
  threadsGet: 'GET /api/v2/threads',
  threadsPost: 'POST /api/v2/threads',
  threadGet: 'GET /api/v2/threads/[id]',
  threadPatch: 'PATCH /api/v2/threads/[id]',
  threadPost: 'POST /api/v2/threads/[id]',
  threadDelete: 'DELETE /api/v2/threads/[id]',
  threadChatPost: 'POST /api/v2/threads/[id]/chat',
  threadDocumentsGet: 'GET /api/v2/threads/[id]/documents',
  threadNamePost: 'POST /api/v2/threads/[id]/name',
  threadSharePost: 'POST /api/v2/threads/[id]/share',
  shareGet: 'GET /api/v2/share/[id]',
  sharePost: 'POST /api/v2/share/[id]',
  shareDocumentsGet: 'GET /api/v2/share/[id]/documents',
  chatCompletePost: 'POST /api/v2/chat/complete',
  chatCompletionsPost: 'POST /api/v1/chat/completions',
  chatCompletionsGet: 'GET /api/v1/chat/completions',
  mcpCompletePost: 'POST /api/v2/mcp-complete',
  mcpCompleteGet: 'GET /api/v2/mcp-complete',

  // Route stages: a failure inside a streamed answer, after its status was sent.
  threadPostStream: 'POST /api/v2/threads/[id] stream',
  threadChatPostStream: 'POST /api/v2/threads/[id]/chat stream',

  // Shared: one place for every route that answers the same failure, so an
  // outage of what they share is one event in a window, not one per route.
  /** apps/auth could not answer a `/v2/users` layer call. */
  authService: 'auth-service',
  /** apps/auth could not verify a service key. */
  serviceKeyVerify: 'service-key verify',
  /** apps/auth could not answer the first-use profile fetch of a signed-in request. */
  requireUser: 'require-user',
  /** apps/auth could not answer an admin request's role check. */
  requireAdmin: 'require-admin',
  /** An error escaped the service-wide middleware, before any route handler ran. */
  middleware: 'middleware',

  // Caught failures that answer no 5xx.
  /** The auth half of an account deletion failed; it is retried later. */
  accountDeleteAuthPending: 'account-delete auth-pending',
  /** The record of a chat-completions request could not be written; the caller is still answered. */
  chatCompletionsInboundLog: 'chat-completions inbound-log',
  chatCompletionsAssistantLog: 'chat-completions assistant-log',
  /** A thread's automatic title could not be made; the thread keeps its default. */
  threadNaming: 'thread-naming',
  /** The tool records of a turn that produced no answer could not be stored. */
  toolCallsOrphanPersist: 'tool-calls orphan-persist',
  /** An idle pooled database connection was lost; the pool replaces it. */
  dbIdleClient: 'db idle-client',
} as const satisfies Record<string, string>);

/**
 * The name of the failure reported at `serviceKeyVerify`: one name on every
 * route that verifies a key, so one outage is one group of events.
 */
export const KEY_VERIFY_UNAVAILABLE = 'KeyVerifyUnavailable';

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
