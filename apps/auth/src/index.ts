// apps/auth — the runnable Better Auth service (spec 300): the only place that
// signs users in, signs them up, resets passwords or manages sessions.
//
// It listens once, on PORT, behind the public domain (owner amendment
// 2026-10-17: no internal listener). The app itself is built in app.ts.
import 'dotenv/config';
import { createDb, getEnv } from '@ansari/auth';

import { initSentry } from './alerts';
import { createApp, createServiceAuth } from './app';
import { assertSchema, assertVerificationTable } from './boot';
import { createServerErrorReporter } from './server-errors';

const env = getEnv();
initSentry(env.SENTRY_DSN, env.ENVIRONMENT);
console.log(`email verification required to sign in: ${env.EMAIL_VERIFICATION_REQUIRED}`);

// No admin check at boot (owner amendment 2026-10-17): admin is the role in
// auth.users alone, granted by scripts/grant-admin.ts, and the window audits it
// (05-audit-admins-auth.sql), so a stale list can never stop sign-in. The boot
// checks are of the schema (boot.ts), and they stop the service only when a
// migration is definitely missing.
const db = createDb();

// One floored reporter for the whole service (#470): the routes get it through
// createApp, and the social providers' key caches through createServiceAuth.
const reportServerError = createServerErrorReporter();
const auth = createServiceAuth(db, { reportServerError });

if (!(await assertSchema(db))) process.exit(1);
if (!(await assertVerificationTable(db, { required: env.EMAIL_VERIFICATION_REQUIRED, report: reportServerError }))) {
  process.exit(1);
}

createApp({ auth, db }, { reportServerError }).listen(env.PORT, () => {
  console.log(`auth service listening on port ${env.PORT}`);
});
