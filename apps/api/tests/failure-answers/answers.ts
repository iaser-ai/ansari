// The list the failure-answer pins iterate (spec 479, phase 1): one entry per
// failure answer a client can receive from apps/api, with its status, content
// type and shape. A failure answer is a 5xx answer, or a failure signalled
// inside a streamed answer whose status was already sent.
//
// From phase 4 on an entry also names the place its failure is reported at,
// once the code that answers it reports through the module.
//
// From phase 9 an entry names its text too: the entry of the failure texts
// table (#489) a client is given, whatever failed.
import { FAILURE_TEXTS, type FailureText } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';

/** The pin files, one per group. */
export type Group =
  | 'users'
  | 'threads'
  | 'chat-streams'
  | 'share'
  | 'account-misc'
  | 'service-key'
  | 'chat-complete'
  | 'health'
  | 'shared-helpers';

/**
 * The body shapes in use:
 * - `detail`: `{ detail: string }`
 * - `error-string`: `{ error: string }`
 * - `openai-error`: `{ error: { message, type, code } }`
 * - `status-only`: the health body, `{ status: 'error', service, timestamp }`, which carries no text
 * - `sse-error-event`: an event stream whose last frame is `{ type: 'error', message: string }`
 * - `appended-text`: a streamed body that ends with a blank line and `Error: …`
 */
export type Shape = 'detail' | 'error-string' | 'openai-error' | 'status-only' | 'sse-error-event' | 'appended-text';

export interface FailureAnswer {
  id: string;
  group: Group;
  /** The route pattern under `/api`, or the helper's file for a shared helper. */
  route: string;
  method: string;
  /** How the pin makes it happen. */
  plant: string;
  status: number;
  contentType: 'application/json' | 'text/event-stream';
  shape: Shape;
  /** Where the failure is reported; absent until its code reports through the module. */
  place?: string;
  /** The text a client is given, an entry of the failure texts; `null` for the answer that carries none. */
  text: FailureText | null;
}

/** An entry as listed: its place and its text are joined on by its id. */
type Listed = Omit<FailureAnswer, 'place' | 'text'>;

const JSON_TYPE = 'application/json' as const;
const STREAM_TYPE = 'text/event-stream' as const;

function detail(id: string, group: Group, route: string, method: string, plant: string, status = 500): Listed {
  return { id, group, route, method, plant, status, contentType: JSON_TYPE, shape: 'detail' };
}

const LISTED: Listed[] = [
  // users
  detail('login-500', 'users', '/v2/users/login', 'POST', 'sign-in rejects'),
  detail('login-503', 'users', '/v2/users/login', 'POST', 'sign-in rejects: auth service unavailable', 503),
  detail('login-503-profile', 'users', '/v2/users/login', 'POST', 'the app row cannot be resolved: unavailable', 503),
  detail('register-500', 'users', '/v2/users/register', 'POST', 'the address lookup rejects'),
  detail('register-503', 'users', '/v2/users/register', 'POST', 'sign-up rejects: auth service unavailable', 503),
  detail('refresh-500', 'users', '/v2/users/refresh_token', 'POST', 'minting rejects'),
  detail('refresh-503', 'users', '/v2/users/refresh_token', 'POST', 'minting rejects: auth service unavailable', 503),
  detail('logout-500', 'users', '/v2/users/logout', 'POST', 'authentication rejects'),
  detail('logout-503', 'users', '/v2/users/logout', 'POST', 'revoking rejects: auth service unavailable', 503),
  detail('me-get-500', 'users', '/v2/users/me', 'GET', 'authentication rejects'),
  detail('me-delete-500', 'users', '/v2/users/me', 'DELETE', 'authentication rejects'),

  // threads
  detail('threads-list-500', 'threads', '/v2/threads', 'GET', 'authentication rejects'),
  detail('threads-create-500', 'threads', '/v2/threads', 'POST', 'authentication rejects'),
  detail('thread-get-500', 'threads', '/v2/threads/[id]', 'GET', 'authentication rejects'),
  detail('thread-patch-500', 'threads', '/v2/threads/[id]', 'PATCH', 'authentication rejects'),
  detail('thread-delete-500', 'threads', '/v2/threads/[id]', 'DELETE', 'authentication rejects'),
  detail('thread-name-500', 'threads', '/v2/threads/[id]/name', 'POST', 'authentication rejects'),
  detail('thread-documents-500', 'threads', '/v2/threads/[id]/documents', 'GET', 'authentication rejects'),
  detail('thread-share-500', 'threads', '/v2/threads/[id]/share', 'POST', 'authentication rejects'),

  // chat-streams
  detail('thread-post-500', 'chat-streams', '/v2/threads/[id]', 'POST', 'authentication rejects, before the stream'),
  {
    id: 'thread-post-stream-engine',
    group: 'chat-streams',
    route: '/v2/threads/[id]',
    method: 'POST',
    plant: 'the facilitator yields an error event',
    status: 200,
    contentType: STREAM_TYPE,
    shape: 'appended-text',
  },
  {
    id: 'thread-post-stream-empty',
    group: 'chat-streams',
    route: '/v2/threads/[id]',
    method: 'POST',
    plant: 'the facilitator finishes with no text',
    status: 200,
    contentType: STREAM_TYPE,
    shape: 'appended-text',
  },
  {
    id: 'thread-post-stream-throw',
    group: 'chat-streams',
    route: '/v2/threads/[id]',
    method: 'POST',
    plant: 'the facilitator stream throws',
    status: 200,
    contentType: STREAM_TYPE,
    shape: 'appended-text',
  },
  detail('chat-post-500', 'chat-streams', '/v2/threads/[id]/chat', 'POST', 'authentication rejects, before the stream'),
  {
    id: 'chat-post-stream-engine',
    group: 'chat-streams',
    route: '/v2/threads/[id]/chat',
    method: 'POST',
    plant: 'the facilitator yields an error event',
    status: 200,
    contentType: STREAM_TYPE,
    shape: 'sse-error-event',
  },
  {
    id: 'chat-post-stream-empty',
    group: 'chat-streams',
    route: '/v2/threads/[id]/chat',
    method: 'POST',
    plant: 'the facilitator finishes with no text',
    status: 200,
    contentType: STREAM_TYPE,
    shape: 'sse-error-event',
  },
  {
    id: 'chat-post-stream-throw',
    group: 'chat-streams',
    route: '/v2/threads/[id]/chat',
    method: 'POST',
    plant: 'the facilitator stream throws',
    status: 200,
    contentType: STREAM_TYPE,
    shape: 'sse-error-event',
  },

  // share
  detail('share-get-500', 'share', '/v2/share/[id]', 'GET', 'the share lookup rejects'),
  detail('share-post-500', 'share', '/v2/share/[id]', 'POST', 'authentication rejects'),
  detail('share-documents-500', 'share', '/v2/share/[id]/documents', 'GET', 'the share lookup rejects'),

  // account-misc
  detail('preferences-get-500', 'account-misc', '/v2/preferences', 'GET', 'authentication rejects'),
  detail('preferences-put-500', 'account-misc', '/v2/preferences', 'PUT', 'authentication rejects'),
  detail('terms-acceptance-get-500', 'account-misc', '/v2/terms/acceptance', 'GET', 'authentication rejects'),
  detail('terms-acceptance-post-500', 'account-misc', '/v2/terms/acceptance', 'POST', 'authentication rejects'),
  detail('feedback-500', 'account-misc', '/v2/feedback', 'POST', 'authentication rejects'),
  detail('app-check-500', 'account-misc', '/v2/app-check', 'POST', 'the body cannot be read'),
  detail('admin-stats-500', 'account-misc', '/v2/admin/stats', 'GET', 'a statistics query rejects'),
  detail(
    'request-reset-503',
    'account-misc',
    '/v2/request_password_reset',
    'POST',
    'the reset request rejects: auth service unavailable',
    503
  ),
  detail('reset-500', 'account-misc', '/v2/reset_password', 'POST', 'the reset rejects'),
  detail('reset-503', 'account-misc', '/v2/reset_password', 'POST', 'the reset rejects: auth service unavailable', 503),

  // service-key
  {
    id: 'completions-503-key',
    group: 'service-key',
    route: '/v1/chat/completions',
    method: 'POST',
    plant: 'the key cannot be verified',
    status: 503,
    contentType: JSON_TYPE,
    shape: 'openai-error',
  },
  {
    id: 'completions-503-model',
    group: 'service-key',
    route: '/v1/chat/completions',
    method: 'POST',
    plant: 'the requested model is not configured on this server',
    status: 503,
    contentType: JSON_TYPE,
    shape: 'openai-error',
  },
  {
    id: 'completions-503-mistral',
    group: 'service-key',
    route: '/v1/chat/completions',
    method: 'POST',
    plant: 'the Mistral model is requested and not configured on this server',
    status: 503,
    contentType: JSON_TYPE,
    shape: 'openai-error',
  },
  {
    id: 'completions-500-engine',
    group: 'service-key',
    route: '/v1/chat/completions',
    method: 'POST',
    plant: 'the facilitator yields an error event',
    status: 500,
    contentType: JSON_TYPE,
    shape: 'openai-error',
  },
  {
    id: 'completions-500-throw',
    group: 'service-key',
    route: '/v1/chat/completions',
    method: 'POST',
    plant: 'the facilitator stream throws',
    status: 500,
    contentType: JSON_TYPE,
    shape: 'openai-error',
  },
  {
    id: 'mcp-post-503-key',
    group: 'service-key',
    route: '/v2/mcp-complete',
    method: 'POST',
    plant: 'the key cannot be verified',
    status: 503,
    contentType: JSON_TYPE,
    shape: 'error-string',
  },
  {
    id: 'mcp-post-502-empty',
    group: 'service-key',
    route: '/v2/mcp-complete',
    method: 'POST',
    plant: 'the facilitator finishes with no text',
    status: 502,
    contentType: JSON_TYPE,
    shape: 'error-string',
  },
  {
    id: 'mcp-post-500-engine',
    group: 'service-key',
    route: '/v2/mcp-complete',
    method: 'POST',
    plant: 'the facilitator yields an error event',
    status: 500,
    contentType: JSON_TYPE,
    shape: 'error-string',
  },
  {
    id: 'mcp-post-500',
    group: 'service-key',
    route: '/v2/mcp-complete',
    method: 'POST',
    plant: 'the thread cannot be created',
    status: 500,
    contentType: JSON_TYPE,
    shape: 'error-string',
  },
  {
    id: 'mcp-get-500',
    group: 'service-key',
    route: '/v2/mcp-complete',
    method: 'GET',
    plant: 'the thread cannot be created',
    status: 500,
    contentType: JSON_TYPE,
    shape: 'error-string',
  },

  // chat-complete
  detail('chat-complete-500', 'chat-complete', '/v2/chat/complete', 'POST', 'authentication rejects'),
  detail('chat-complete-500-empty', 'chat-complete', '/v2/chat/complete', 'POST', 'the facilitator finishes with no text'),
  detail('chat-complete-500-parse', 'chat-complete', '/v2/chat/complete', 'POST', 'the answer is not the JSON asked for'),
  detail('chat-complete-500-format', 'chat-complete', '/v2/chat/complete', 'POST', 'the answer is JSON of the wrong form'),
  detail('chat-complete-500-engine', 'chat-complete', '/v2/chat/complete', 'POST', 'the facilitator yields an error event'),
  detail('chat-complete-500-throw', 'chat-complete', '/v2/chat/complete', 'POST', 'the facilitator stream throws'),
  detail('chat-complete-500-ended', 'chat-complete', '/v2/chat/complete', 'POST', 'the facilitator stream ends with no final event'),

  // health
  {
    id: 'health-503',
    group: 'health',
    route: '/health',
    method: 'GET',
    plant: 'the database ping rejects',
    status: 503,
    contentType: JSON_TYPE,
    shape: 'status-only',
  },

  // shared-helpers
  detail('require-user-503', 'shared-helpers', 'lib/auth/require-user.ts', 'any', 'the app row cannot be resolved: unavailable', 503),
  detail('require-admin-503', 'shared-helpers', 'lib/auth/require-admin.ts', 'any', 'the role check rejects: auth service unavailable', 503),
  detail('legacy-unavailable-503', 'shared-helpers', 'lib/auth-service/legacy.ts', 'any', 'called directly', 503),
];

/**
 * The place each answer's failure is reported at, by the answer's id. An
 * apps/auth outage is reported at one place by every route it fails.
 */
export const PLACE_OF: Record<string, string> = {
  'login-500': PLACES.usersLoginPost,
  'login-503': PLACES.authService,
  'login-503-profile': PLACES.authService,
  'register-500': PLACES.usersRegisterPost,
  'register-503': PLACES.authService,
  'refresh-500': PLACES.usersRefreshTokenPost,
  'refresh-503': PLACES.authService,
  'logout-500': PLACES.usersLogoutPost,
  'logout-503': PLACES.authService,
  'me-get-500': PLACES.usersMeGet,
  'me-delete-500': PLACES.usersMeDelete,
  'preferences-get-500': PLACES.preferencesGet,
  'preferences-put-500': PLACES.preferencesPut,
  'terms-acceptance-get-500': PLACES.termsAcceptanceGet,
  'terms-acceptance-post-500': PLACES.termsAcceptancePost,
  'feedback-500': PLACES.feedbackPost,
  'app-check-500': PLACES.appCheckPost,
  'admin-stats-500': PLACES.adminStatsGet,
  'request-reset-503': PLACES.authService,
  'reset-500': PLACES.resetPasswordPost,
  'reset-503': PLACES.authService,
  'legacy-unavailable-503': PLACES.authService,
  'health-503': PLACES.healthGet,
  'threads-list-500': PLACES.threadsGet,
  'threads-create-500': PLACES.threadsPost,
  'thread-get-500': PLACES.threadGet,
  'thread-patch-500': PLACES.threadPatch,
  'thread-delete-500': PLACES.threadDelete,
  'thread-name-500': PLACES.threadNamePost,
  'thread-documents-500': PLACES.threadDocumentsGet,
  'thread-share-500': PLACES.threadSharePost,
  'thread-post-500': PLACES.threadPost,
  // Inside the stream: the engine's failure at the route's place, the stream's own at its stage.
  'thread-post-stream-engine': PLACES.threadPost,
  'thread-post-stream-empty': PLACES.threadPostStream,
  'thread-post-stream-throw': PLACES.threadPostStream,
  'chat-post-500': PLACES.threadChatPost,
  'chat-post-stream-engine': PLACES.threadChatPost,
  'chat-post-stream-empty': PLACES.threadChatPostStream,
  'chat-post-stream-throw': PLACES.threadChatPostStream,
  'share-get-500': PLACES.shareGet,
  'share-post-500': PLACES.sharePost,
  'share-documents-500': PLACES.shareDocumentsGet,
  'completions-503-key': PLACES.serviceKeyVerify,
  'completions-503-model': PLACES.chatCompletionsPost,
  'completions-503-mistral': PLACES.chatCompletionsPost,
  'completions-500-engine': PLACES.chatCompletionsPost,
  'completions-500-throw': PLACES.chatCompletionsPost,
  'mcp-post-503-key': PLACES.serviceKeyVerify,
  'mcp-post-500-engine': PLACES.mcpCompletePost,
  'mcp-post-500': PLACES.mcpCompletePost,
  'mcp-get-500': PLACES.mcpCompleteGet,
  'chat-complete-500': PLACES.chatCompletePost,
  'chat-complete-500-throw': PLACES.chatCompletePost,
  'chat-complete-500-empty': PLACES.chatCompletePost,
  'chat-complete-500-parse': PLACES.chatCompletePost,
  'chat-complete-500-format': PLACES.chatCompletePost,
  'chat-complete-500-engine': PLACES.chatCompletePost,
  'chat-complete-500-ended': PLACES.chatCompletePost,
  'mcp-post-502-empty': PLACES.mcpCompletePost,
  'require-user-503': PLACES.requireUser,
  'require-admin-503': PLACES.requireAdmin,
};

const T = FAILURE_TEXTS;

/**
 * The text of each answer, by the answer's id. An answer whose failure is a
 * caught error with no wording of its own carries the default; the pins'
 * engine is a stand-in that yields the engine's `takingTooLong` wording, and
 * the routes pass the engine's text on.
 */
export const TEXT_OF: Record<string, FailureText | null> = {
  'login-500': T.login,
  'login-503': T.authUnavailable,
  'login-503-profile': T.authUnavailable,
  'register-500': T.registration,
  'register-503': T.authUnavailable,
  'refresh-500': T.tokenRefresh,
  'refresh-503': T.authUnavailable,
  'logout-500': T.logout,
  'logout-503': T.authUnavailable,
  'me-get-500': T.getUserInfo,
  'me-delete-500': T.deleteAccount,
  'threads-list-500': T.listThreads,
  'threads-create-500': T.createThread,
  'thread-get-500': T.getThread,
  'thread-patch-500': T.updateThread,
  'thread-delete-500': T.deleteThread,
  'thread-name-500': T.renameThread,
  'thread-documents-500': T.getThreadDocuments,
  'thread-share-500': T.createShareLink,
  'thread-post-500': T.processChatMessage,
  'thread-post-stream-engine': T.takingTooLong,
  'thread-post-stream-empty': T.emptyAnswer,
  'thread-post-stream-throw': T.default,
  'chat-post-500': T.processChatMessage,
  'chat-post-stream-engine': T.takingTooLong,
  'chat-post-stream-empty': T.emptyAnswer,
  'chat-post-stream-throw': T.default,
  'share-get-500': T.getSharedContent,
  'share-post-500': T.createShareLink,
  'share-documents-500': T.getSharedDocuments,
  'preferences-get-500': T.getPreferences,
  'preferences-put-500': T.updatePreferences,
  'terms-acceptance-get-500': T.getTermsAcceptance,
  'terms-acceptance-post-500': T.recordTermsAcceptance,
  'feedback-500': T.submitFeedback,
  'app-check-500': T.internalServerError,
  'admin-stats-500': T.internalServerError,
  'request-reset-503': T.authUnavailable,
  'reset-500': T.passwordReset,
  'reset-503': T.authUnavailable,
  'completions-503-key': T.authUnavailableSentence,
  'completions-503-model': T.modelNotConfigured,
  'completions-503-mistral': T.mistralNotConfigured,
  'completions-500-engine': T.takingTooLong,
  'completions-500-throw': T.default,
  'mcp-post-503-key': T.authUnavailable,
  'mcp-post-502-empty': T.emptyAnswerRetry,
  'mcp-post-500-engine': T.takingTooLong,
  'mcp-post-500': T.default,
  'mcp-get-500': T.default,
  'chat-complete-500': T.processChatMessage,
  'chat-complete-500-empty': T.emptyAnswer,
  'chat-complete-500-parse': T.parseModelResponse,
  'chat-complete-500-format': T.invalidModelResponse,
  'chat-complete-500-engine': T.takingTooLong,
  'chat-complete-500-throw': T.processChatMessage,
  'chat-complete-500-ended': T.unexpectedEndOfStream,
  'health-503': null,
  'require-user-503': T.authUnavailable,
  'require-admin-503': T.authUnavailable,
  'legacy-unavailable-503': T.authUnavailable,
};

export const ANSWERS: FailureAnswer[] = LISTED.map((answer) => {
  if (!(answer.id in TEXT_OF)) throw new Error(`no text listed for ${answer.id}`);
  const text = TEXT_OF[answer.id];
  return answer.id in PLACE_OF ? { ...answer, place: PLACE_OF[answer.id], text } : { ...answer, text };
});

/**
 * Every `route.ts` under `src/app/api`, by its directory. A route with no
 * failure answer of its own is listed too, with the reason.
 */
export const ROUTE_FILES: Record<string, { answers: 'listed' } | { answers: 'none'; why: string }> = {
  health: { answers: 'listed' },
  'v1/chat/completions': { answers: 'listed' },
  'v2/%5Fdiag/client-ip': { answers: 'none', why: 'reads request headers only; it has no catch and answers no 5xx' },
  'v2/admin/stats': { answers: 'listed' },
  'v2/app-check': { answers: 'listed' },
  'v2/chat/complete': { answers: 'listed' },
  'v2/feedback': { answers: 'listed' },
  'v2/mcp-complete': { answers: 'listed' },
  'v2/preferences': { answers: 'listed' },
  'v2/request_password_reset': { answers: 'listed' },
  'v2/reset_password': { answers: 'listed' },
  'v2/share/[id]': { answers: 'listed' },
  'v2/share/[id]/documents': { answers: 'listed' },
  'v2/terms/acceptance': { answers: 'listed' },
  'v2/threads': { answers: 'listed' },
  'v2/threads/[id]': { answers: 'listed' },
  'v2/threads/[id]/chat': { answers: 'listed' },
  'v2/threads/[id]/documents': { answers: 'listed' },
  'v2/threads/[id]/name': { answers: 'listed' },
  'v2/threads/[id]/share': { answers: 'listed' },
  'v2/users/login': { answers: 'listed' },
  'v2/users/logout': { answers: 'listed' },
  'v2/users/me': { answers: 'listed' },
  'v2/users/refresh_token': { answers: 'listed' },
  'v2/users/register': { answers: 'listed' },
};
