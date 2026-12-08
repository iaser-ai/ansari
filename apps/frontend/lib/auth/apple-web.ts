// Sign in with Apple on the web (#466). Apple JS is initialised with
// `redirectURI` = this page's own origin + APPLE_WEB_REDIRECT_PATH, and apps/auth
// sends the same URI when it exchanges a web code at account deletion (S10).
// The server holds the same string (apps/auth/src/apple/client.ts); a test in
// apps/auth reads both files and fails if they differ. A page exists at this
// path and reads nothing from its URL.
export const APPLE_WEB_REDIRECT_PATH = '/auth/apple';
