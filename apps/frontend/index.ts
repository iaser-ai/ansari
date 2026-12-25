// The app entry. On the web, a password-reset link's token leaves the address
// before expo-router loads (lib/auth/strip-reset-token.ts); then the router
// starts as usual. ES modules evaluate in import order, so the first import's
// side effect has run before the router's module is evaluated. A body
// statement would NOT do: imports are hoisted above it. lib/auth/reset-token.test.ts
// ("the app entry strips before the router loads") pins the order.
//
// Error reporting (#468) starts in between: after the token has left the
// address, and before the router and every screen, so their failures are seen.
import './lib/auth/strip-reset-token';
import './lib/sentry/start';
import 'expo-router/entry';
