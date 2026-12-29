// The failure texts (#479, #489): every wording a client can be given for a
// failure, and no other. A failure answer's text is one of these entries; it
// is never built from a caught error, in whole or in part.
//
// `failureAnswer` (answers.ts) and the engine's `error` event take a
// `FailureText`, a type only this file produces: a plain string, an error's
// message included, does not typecheck where one is required
// (failure-texts.type-check.ts holds that). The helper also checks the value
// when it builds an answer, so a string that reached it untyped is answered
// with the default.
//
// An entry is used where its wording was used before this table existed. To
// give a new failure its own wording, add an entry; otherwise leave the text
// out and the default is sent.
//
// This file imports nothing.

declare const failureText: unique symbol;

/** A wording from `FAILURE_TEXTS`. */
export type FailureText = string & { readonly [failureText]: true };

function table<const Entries extends Record<string, string>>(
  entries: Entries
): { readonly [Name in keyof Entries]: FailureText } {
  // The one cast that makes a string a failure text.
  return Object.freeze(entries) as unknown as { readonly [Name in keyof Entries]: FailureText };
}

export const FAILURE_TEXTS = table({
  /** The wording of a failure that has none of its own. */
  default: 'Something went wrong. Please try again.',

  // Accounts and sessions
  authUnavailable: 'Authentication service unavailable',
  authUnavailableSentence: 'Authentication service unavailable.',
  login: 'Login failed',
  logout: 'Logout failed',
  registration: 'Registration failed',
  tokenRefresh: 'Token refresh failed',
  passwordReset: 'Password reset failed',
  getUserInfo: 'Failed to get user info',
  deleteAccount: 'Failed to delete account',

  // Threads and shares
  listThreads: 'Failed to list threads',
  createThread: 'Failed to create thread',
  getThread: 'Failed to get thread',
  updateThread: 'Failed to update thread',
  deleteThread: 'Failed to delete thread',
  renameThread: 'Failed to rename thread',
  getThreadDocuments: 'Failed to get thread documents',
  createShareLink: 'Failed to create share link',
  getSharedContent: 'Failed to get shared content',
  getSharedDocuments: 'Failed to get shared documents',

  // Preferences, terms, feedback and the rest
  getPreferences: 'Failed to get preferences',
  updatePreferences: 'Failed to update preferences',
  getTermsAcceptance: 'Failed to get terms acceptance',
  recordTermsAcceptance: 'Failed to record terms acceptance',
  submitFeedback: 'Failed to submit feedback',
  internalServerError: 'Internal server error',

  // Chat
  processChatMessage: 'Failed to process chat message',
  parseModelResponse: 'Failed to parse AI model response',
  invalidModelResponse: 'Invalid response format from AI model',
  unexpectedEndOfStream: 'Unexpected end of stream',
  emptyAnswerRetry: 'The model returned an empty answer. Please retry.',
  modelNotConfigured:
    "Model 'ansari-facilitator-inkling' is not configured on this server (INKLING_API_KEY/TINKER_API_KEY unset).",
  mistralNotConfigured:
    "Model 'ansari-facilitator-mistral' is not configured on this server (MISTRAL_API_KEY unset).",

  // The engine's wordings
  emptyAnswer: 'The model returned an empty answer. Please try again.',
  safetyBlocked: 'The response was blocked by the provider. Please rephrase your question and try again.',
  takingTooLong: 'This is taking longer than expected. Please try again.',
  conversationTooLong:
    'Ansari could not answer because this conversation is too long. Please try again, or start a new conversation.',
  noUserMessage: 'No user message to process',
  maxIterations: 'Maximum iterations reached',
});

const WORDINGS: ReadonlySet<string> = new Set(Object.values(FAILURE_TEXTS));

/** True for a string that is an entry of the table. */
export function isFailureText(text: unknown): text is FailureText {
  return typeof text === 'string' && WORDINGS.has(text);
}
