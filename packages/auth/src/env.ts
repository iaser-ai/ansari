// Self-contained env contract for the Better Auth stack.
//
// Design decision #2 (see codev/plans/59-*): validate with a small zod schema
// that mirrors apps/api's lib/config.ts (lazy, memoized, fail-fast on first
// ACCESS) rather than pulling in @t3-oss/env-core. This keeps the auth stack
// self-contained, consistent with the rest of the repo, and free of a dep that
// would otherwise need pinning (the workspace catalog is not extended for #59).
//
// Validation is lazy so that merely IMPORTING @ansari/auth does not throw when
// env is absent (e.g. `tsc`/`tsdown` never execute the module; tests set env
// explicitly). It runs the first time `getEnv()` is called — which is inside
// `createAuth()`/`createDb()`.
import { ENVIRONMENTS, environmentIssue } from '@ansari/types/environment';
import { z } from 'zod';

/** One optional value, trimmed; blank counts as unset. */
const optionalValue = z
  .string()
  .optional()
  .transform((raw) => raw?.trim() || undefined);

/** An optional comma list: each entry trimmed, blanks dropped, duplicates removed, order kept. */
const optionalList = z
  .string()
  .optional()
  .transform((raw) => [...new Set((raw ?? '').split(',').map((v) => v.trim()).filter((v) => v.length > 0))]);

/** Exported for the env-template test (apps/auth/tests/env-templates.test.ts). */
export const envSchema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  BETTER_AUTH_SECRET: z
    .string()
    .min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  BETTER_AUTH_URL: z.string().url('BETTER_AUTH_URL must be a valid URL'),
  // Comma-separated exact web origins (apps/frontend's), for CORS and
  // trustedOrigins. One origin is a list of one.
  CORS_ORIGIN: z
    .string()
    .transform((raw) =>
      raw
        .split(',')
        .map((o) => o.trim())
        .filter((o) => o.length > 0)
    )
    .pipe(z.array(z.url('CORS_ORIGIN must be a comma list of URLs')).min(1)),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  // The deployment label (#314 Amendment 3): the Sentry environment and the
  // service-key prefix's environment. Required everywhere, no default (owner,
  // 2026-11-12); staging or production under NODE_ENV=production (below).
  ENVIRONMENT: z.enum(ENVIRONMENTS),
  // apps/api's own origin, sent as `Origin` by its /v2/users/* layer, whose
  // server-side fetch carries Sec-Fetch-Mode and so meets better-auth's CSRF
  // check. It joins trustedOrigins ONLY, never the CORS allowlist, so a
  // browser on that origin gets no CORS allow headers (spec 300 phase 8).
  AUTH_LAYER_ORIGIN: z.url('AUTH_LAYER_ORIGIN must be a valid URL'),

  // JWT claims (spec 300). `iss` is this service's public origin
  // (https://auth.askansari.ai, or auth-staging in staging); `aud` names
  // apps/api. Both are set explicitly so they never silently follow baseURL.
  AUTH_JWT_ISSUER: z.string().url('AUTH_JWT_ISSUER must be a valid URL'),
  AUTH_JWT_AUDIENCE: z.string().min(1, 'AUTH_JWT_AUDIENCE is required'),
  // Reset emails are sent from here after cutover. Never logged.
  RESEND_API_KEY: z.string().min(20, 'RESEND_API_KEY must be at least 20 characters'),
  // Base of the emailed reset link: `${FRONTEND_URL}/reset-password?token=…`.
  FRONTEND_URL: z.string().url('FRONTEND_URL must be a valid URL'),
  // Optional newsletter integration; unset disables the opt-in subscribe.
  MARKETMAKER_URL: z.string().url('MARKETMAKER_URL must be a valid URL').optional(),
  // apps/auth's one listener, behind the public domain. There is no internal
  // listener and no shared credential (owner amendment, 2026-10-17).
  PORT: z.coerce.number().int().min(1).max(65535).default(3100),
  // Whether an email-and-password account must prove its address before it can
  // sign in (#483). Exactly `true` or `false`. Required under
  // NODE_ENV=production (below), so the rule is never off by oversight; unset
  // elsewhere means false, which getEnv() fills in.
  EMAIL_VERIFICATION_REQUIRED: z
    .enum(['true', 'false'])
    .transform((raw) => raw === 'true')
    .optional(),
  // apps/auth's Sentry project (the list-walk alert). Unset disables sending.
  SENTRY_DSN: z.string().url('SENTRY_DSN must be a valid URL').optional(),

  // Google and Apple ID-token sign-in (#466). All optional: with none set,
  // neither provider is registered and the service behaves as before. They are
  // public client identifiers, not secrets; no provider secret is needed to
  // verify an ID token. social/config.ts turns them into the accepted audiences.
  // The Google Web client id: the audience of web tokens and of Android tokens.
  GOOGLE_CLIENT_ID: optionalValue,
  // Google iOS client ids, comma list.
  GOOGLE_IOS_CLIENT_ID: optionalList,
  // Google Android client ids, one per signing key, comma list; checked as `azp`.
  GOOGLE_ANDROID_CLIENT_ID: optionalList,
  // The Apple Services ID: the audience of web tokens.
  APPLE_CLIENT_ID: optionalValue,
  // iOS bundle ids, comma list: the audience of tokens from the iPhone sheet.
  APPLE_APP_BUNDLE_IDENTIFIER: optionalList,

  // Disconnecting Apple when an account is deleted (#466, S10), apps/auth only.
  // All three or none; apps/auth checks them at boot (revocation-config.ts)
  // and turns revocation off with one warning naming the variables at fault.
  // No refinement here, so a bad value never fails boot or quotes itself.
  // The Apple developer team id (10 upper-case letters or digits).
  APPLE_TEAM_ID: z.string().optional(),
  // The id of the Sign in with Apple key (10 upper-case letters or digits).
  APPLE_KEY_ID: z.string().optional(),
  // That key's .p8 content (PKCS#8 PEM, EC P-256), real or `\n` line breaks. Never logged.
  APPLE_PRIVATE_KEY: z.string().optional(),
}).superRefine((env, ctx) => {
  const issue = environmentIssue(env.NODE_ENV, env.ENVIRONMENT);
  if (issue) ctx.addIssue({ code: 'custom', path: ['ENVIRONMENT'], message: issue });
  if (env.NODE_ENV === 'production' && env.EMAIL_VERIFICATION_REQUIRED === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['EMAIL_VERIFICATION_REQUIRED'],
      message: 'EMAIL_VERIFICATION_REQUIRED must be set to true or false when NODE_ENV=production',
    });
  }
});

export type AuthEnv = Omit<z.output<typeof envSchema>, 'EMAIL_VERIFICATION_REQUIRED'> & {
  EMAIL_VERIFICATION_REQUIRED: boolean;
};

let cachedEnv: AuthEnv | null = null;

export function getEnv(): AuthEnv {
  if (cachedEnv) {
    return cachedEnv;
  }

  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    // Name the offending vars and point at the template — this fires when the
    // auth service is started without its env (e.g. `pnpm auth dev` before
    // copying apps/auth/.env.example → .env). `pnpm dev` starts apps/auth too:
    // `tsx watch` stays up after this throws, so a missing auth env shows here
    // in auth's pane and api + frontend keep running (`pnpm dev:no-auth` skips
    // auth entirely).
    const vars = [...new Set(result.error.issues.map((i) => String(i.path[0])))].join(', ');
    throw new Error(
      `@ansari/auth env validation failed for: ${vars}. ` +
        `Set these before running the auth service — see apps/auth/.env.example ` +
        `(BETTER_AUTH_SECRET must be >= 32 chars, RESEND_API_KEY >= 20; ` +
        `BETTER_AUTH_URL, AUTH_JWT_ISSUER and FRONTEND_URL must be URLs; CORS_ORIGIN a comma list of URLs; ` +
        `ENVIRONMENT one of development, staging, production, and staging or production when NODE_ENV=production; ` +
        `EMAIL_VERIFICATION_REQUIRED true or false, and set when NODE_ENV=production).`
    );
  }

  cachedEnv = {
    ...result.data,
    EMAIL_VERIFICATION_REQUIRED: result.data.EMAIL_VERIFICATION_REQUIRED ?? false,
  };
  return cachedEnv;
}

/**
 * Test-only: clear the memoized env so a subsequent `getEnv()` re-parses
 * `process.env`. Mirrors apps/api's `resetEnvCache`.
 */
export function resetEnvCache(): void {
  cachedEnv = null;
}
