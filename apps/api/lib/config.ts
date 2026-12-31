import { ENVIRONMENTS, environmentIssue } from '@ansari/types/environment';
import { z } from 'zod';

const AUTH_SERVICE_VARS = [
  'AUTH_URL',
  'AUTH_JWT_ISSUER',
  'AUTH_JWT_AUDIENCE',
  'AUTH_LAYER_ORIGIN',
] as const;

/** Optional elsewhere, required under NODE_ENV=production: a name added here must also be in the deploy docs (tests/cutover-docs.test.ts). */
export const PRODUCTION_REQUIRED_VARS = [...AUTH_SERVICE_VARS, 'FRONTEND_URL'] as const;

/** An http(s) origin and nothing more: no path, query, fragment or credentials. A bare trailing slash passes. */
function isWebOrigin(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    url.username === '' &&
    url.password === '' &&
    url.pathname === '/' &&
    url.search === '' &&
    url.hash === ''
  );
}

/** The reasoning efforts Mistral 5 Flash takes; its reasoning cannot be turned off (#605). */
export const MISTRAL_REASONING_EFFORTS = ['low', 'high', 'max'] as const;
export type MistralReasoningEffort = (typeof MISTRAL_REASONING_EFFORTS)[number];

/**
 * https, or http to this machine. The bearer token is sent to this URL. The
 * parsed host is compared, not a prefix: `http://localhost.example.com` is
 * another machine.
 */
function isHttpsOrLoopback(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname } = new URL(value);
  if (protocol === 'https:') return true;
  return protocol === 'http:' && (hostname === 'localhost' || /^127(\.\d{1,3}){3}$/.test(hostname));
}

/** The service-wide per-IP cap when `API_IP_RATE_LIMIT_PER_MINUTE` is unset: twice an `api` key's initial window. */
export const DEFAULT_API_IP_RATE_LIMIT_PER_MINUTE = 600;

export const envSchema = z.object({
  // Database
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  // apps/auth (spec 300; owner amendment 2026-10-17). apps/api reaches it like
  // any other client: its public JWKS, its account endpoints with the user's
  // own JWT, and the layer's anonymous calls, all at AUTH_URL (apps/auth's
  // public origin). There is no shared credential. The issuer it pins is set
  // on its own, never derived from the URL. Optional here so suites that never
  // reach apps/auth run without them; required in production by the
  // refinement below (checked at boot, lib/boot-check.ts), and checked again
  // by `config.authService`.
  AUTH_URL: z.string().url('AUTH_URL must be a valid URL').optional(),
  AUTH_JWT_ISSUER: z.string().url('AUTH_JWT_ISSUER must be a valid URL').optional(),
  AUTH_JWT_AUDIENCE: z.string().min(1, 'AUTH_JWT_AUDIENCE must not be empty').optional(),
  // apps/api's own origin, sent as `Origin` on the layer's calls to apps/auth
  // (which trusts it for CSRF only, never for CORS). Same value as apps/auth's.
  AUTH_LAYER_ORIGIN: z.string().url('AUTH_LAYER_ORIGIN must be a valid URL').optional(),

  // The web app's public origin, which links handed to people are built from
  // (#319: `share_url`). The same value as apps/auth's FRONTEND_URL. Optional
  // here so development and tests run without it; required in production by the
  // refinement below, and checked again by `config.webOrigin`.
  FRONTEND_URL: z
    .string()
    .refine(isWebOrigin, 'FRONTEND_URL must be an http(s) origin with no path')
    .optional(),

  // AI - Facilitator (Gemini)
  // Either Vertex AI (preferred) or the public Gemini API must be configured.
  // Vertex is selected when GOOGLE_CLOUD_PROJECT is set; otherwise the SDK falls back to GEMINI_API_KEY.
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-3.6-flash'),
  // Used ONLY by gemini-client's intra-Vertex 429 failover (#45): when the
  // primary model's capacity pool is congested, the call hops to this model's
  // separate Vertex pool in milliseconds. NOT part of the empty-final retry
  // ladder (#79) — degradation that survives a same-model retry escalates
  // straight to Inkling (off Vertex) instead.
  GEMINI_FALLBACK_MODEL: z.string().default('gemini-3.1-pro-preview'),

  // AI - Facilitator (Vertex AI)
  GOOGLE_CLOUD_PROJECT: z.string().optional(),
  GOOGLE_CLOUD_LOCATION: z.string().default('global'),
  // Path to a service-account JSON file (preferred for local dev).
  GOOGLE_APPLICATION_CREDENTIALS: z.string().optional(),
  // Inline JSON contents of the service account (used on Railway / hosts without a file system).
  GOOGLE_APPLICATION_CREDENTIALS_JSON: z.string().optional(),

  // AI - Inkling (issues #74/#79). The facilitator's off-Vertex backup on
  // Tinker infrastructure: the second rung of the empty-final retry ladder AND
  // the one-shot rescue when a Gemini call fails terminally with budget left.
  // Optional: when unset both are skipped cleanly (logged once) and the ladder
  // is the single same-model retry.
  TINKER_API_KEY: z.string().optional(),
  // Which Inkling model the client requests (issue #90). Overridable per
  // environment so staging can run a fine-tuned LoRA (a tinker://... sampler-
  // weights id) while prod stays on base Inkling.
  INKLING_MODEL: z.string().min(1, 'INKLING_MODEL must not be empty').default('thinkingmachines/Inkling'),
  // Completion cap for Inkling calls (issue #90). MUST sit in the 8192–32768
  // window: max_tokens budgets thinking+answer on this reasoning model (see
  // inkling-client.ts header) — the visible answer follows a hidden reasoning
  // pass, and a cap below 8192 lets that pass starve the visible content to
  // null, while the cap must not manufacture empty-content rescues either
  // (upper bound owner-approved for the staging LoRA at 32768). Out-of-window
  // values fail here at parse — no clamping.
  INKLING_MAX_TOKENS: z.coerce
    .number()
    .int('INKLING_MAX_TOKENS must be an integer')
    .min(8192, 'INKLING_MAX_TOKENS must be in the 8192-32768 window (below 8192 the hidden reasoning pass starves visible content)')
    .max(32768, 'INKLING_MAX_TOKENS must be in the 8192-32768 window')
    .default(8192),
  // Per-call timeout backstop for Inkling requests (issue #90): applies when the
  // caller passes no timeoutMs (the facilitator always does — its calls stay
  // bounded by the Spec 49 request budget). Measured LoRA throughput (~77 tok/s)
  // makes generous ceilings necessary; bounds are sanity rails — below 30s a
  // reasoning-model answer cannot finish, above 600s a hang is indistinguishable
  // from progress. Out-of-window values fail at parse — no clamping.
  INKLING_TIMEOUT_MS: z.coerce
    .number()
    .int('INKLING_TIMEOUT_MS must be an integer')
    .min(30000, 'INKLING_TIMEOUT_MS must be in the 30000-600000 window')
    .max(600000, 'INKLING_TIMEOUT_MS must be in the 30000-600000 window')
    .default(180000),

  // AI - Primary backend switch (issue #95). EXPERIMENTATION ONLY — NOT a
  // supported production configuration. PRIMARY_BACKEND=inkling routes every
  // facilitator primary call through the OpenAI-compatible client instead of
  // Gemini (benchmark runs through the full pipeline, exported LoRAs, a
  // Gemini-outage escape hatch). INKLING_BASE_URL points that client at any
  // OpenAI-compatible /chat/completions endpoint (default: the Tinker prod
  // URL); INKLING_API_KEY authenticates it, falling back to TINKER_API_KEY.
  PRIMARY_BACKEND: z.enum(['gemini', 'inkling']).default('gemini'),
  INKLING_BASE_URL: z
    .string()
    .url('INKLING_BASE_URL must be a valid URL (full /chat/completions endpoint)')
    // The bearer token is sent to this URL — plaintext http would leak it.
    // Loopback is exempt so a local mock/vLLM server stays usable.
    .refine(
      (u) => u.startsWith('https://') || /^http:\/\/(localhost|127\.)/.test(u),
      'INKLING_BASE_URL must use https (http is allowed only for localhost/127.*)'
    )
    .default(
      'https://tinker.thinkingmachines.dev/services/tinker-prod/oai/api/v1/chat/completions'
    ),
  INKLING_API_KEY: z.string().min(1, 'INKLING_API_KEY must not be empty when set').optional(),

  // AI - Mistral (#605), for evaluation only: it answers requests that name
  // `ansari-facilitator-mistral` on /v1/chat/completions and no others. It is
  // no value of PRIMARY_BACKEND, no fallback and no rescue. Without a key those
  // requests get 503. Out-of-range values fail at parse, no clamping.
  MISTRAL_API_KEY: z.string().min(1, 'MISTRAL_API_KEY must not be empty when set').optional(),
  MISTRAL_MODEL: z.string().min(1, 'MISTRAL_MODEL must not be empty').default('mistral-5-flash'),
  MISTRAL_BASE_URL: z
    .string()
    .refine(
      isHttpsOrLoopback,
      'MISTRAL_BASE_URL must be a full https URL (http is allowed only for localhost and 127.x.x.x)'
    )
    .default('https://api.mistral.ai/v1/chat/completions'),
  // Reasoning counts against this cap, so a low one leaves no visible answer.
  MISTRAL_MAX_TOKENS: z.coerce
    .number()
    .int('MISTRAL_MAX_TOKENS must be an integer')
    .min(8192, 'MISTRAL_MAX_TOKENS must be in the 8192-256000 window')
    .max(256000, 'MISTRAL_MAX_TOKENS must be in the 8192-256000 window')
    .default(32768),
  // Caps one call; never extends it past what is left of the request's budget.
  MISTRAL_TIMEOUT_MS: z.coerce
    .number()
    .int('MISTRAL_TIMEOUT_MS must be an integer')
    .min(30000, 'MISTRAL_TIMEOUT_MS must be in the 30000-600000 window')
    .max(600000, 'MISTRAL_TIMEOUT_MS must be in the 30000-600000 window')
    .default(180000),
  // Used when the request sends no `reasoning_effort`.
  MISTRAL_REASONING_EFFORT: z.enum(MISTRAL_REASONING_EFFORTS).default('high'),

  // Islamic Tools
  KALEMAT_API_KEY: z.string().min(1, 'KALEMAT_API_KEY is required'),
  USUL_API_TOKEN: z.string().min(1, 'USUL_API_TOKEN is required'),
  USUL_BASE_URL: z.string().default('https://api.usul.ai/v1/vector-search'),

  // How /v2/mcp-complete treats its service key (#314): `log-only` verifies
  // and records the verdict but serves anyway (the rollout week); `enforce`
  // (the default when unset) refuses a missing or invalid key. Any other value
  // fails validation, so a typo can never quietly open the route. Remove it
  // and the log-only branch one week after enforcement; the follow-up issue
  // is opened at enforce (rollout step 6).
  MCP_COMPLETE_KEY_MODE: z.enum(['log-only', 'enforce']).optional(),

  // Thread history limits (issue #400), in estimated tokens of the history a
  // turn would send (lib/facilitator/history-limit.ts). At WARN the answer
  // opens with a notice to start a new conversation; at BLOCK no model is
  // called and the notice is the answer. WARN must be below BLOCK (checked
  // below); anything but a positive integer fails here, no clamping.
  // The service-wide per-IP cap, in requests per minute (#441, Amendment A3):
  // the one number the middleware (`src/middleware.ts`) counts against, per
  // IP on the keyed and anonymous rules and per IP and bearer on the rest.
  // It must stay above the largest rate window of any `api` key (300 at
  // issue), so a client inside its key's limit never meets it.
  API_IP_RATE_LIMIT_PER_MINUTE: z.coerce
    .number()
    .int('API_IP_RATE_LIMIT_PER_MINUTE must be an integer')
    .min(1, 'API_IP_RATE_LIMIT_PER_MINUTE must be at least 1')
    .max(100_000, 'API_IP_RATE_LIMIT_PER_MINUTE must be at most 100000')
    .default(DEFAULT_API_IP_RATE_LIMIT_PER_MINUTE),

  THREAD_HISTORY_WARN_TOKENS: z.coerce
    .number()
    .int('THREAD_HISTORY_WARN_TOKENS must be an integer')
    .positive('THREAD_HISTORY_WARN_TOKENS must be positive')
    .default(150000),
  THREAD_HISTORY_BLOCK_TOKENS: z.coerce
    .number()
    .int('THREAD_HISTORY_BLOCK_TOKENS must be an integer')
    .positive('THREAD_HISTORY_BLOCK_TOKENS must be positive')
    .default(200000),

  // App version control
  MAINTENANCE_MODE: z
    .enum(['true', 'false', 'True', 'False', '1', '0'])
    .default('false')
    .transform((v) => v.toLowerCase() === 'true' || v === '1'),
  IOS_MINIMUM_BUILD_VERSION: z.coerce.number().int().default(1),
  IOS_LATEST_BUILD_VERSION: z.coerce.number().int().default(1),
  ANDROID_MINIMUM_BUILD_VERSION: z.coerce.number().int().default(1),
  ANDROID_LATEST_BUILD_VERSION: z.coerce.number().int().default(1),

  // Optional
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  // The deployment label (#314 Amendment 3): the Sentry environment. Required
  // everywhere, no default (owner, 2026-11-12); staging or production under
  // NODE_ENV=production (below). Checked at production boot
  // (lib/boot-check.ts), at first config access elsewhere, never at build.
  ENVIRONMENT: z.enum(ENVIRONMENTS),
}).superRefine((env, ctx) => {
  const environment = environmentIssue(env.NODE_ENV, env.ENVIRONMENT);
  if (environment) ctx.addIssue({ code: 'custom', path: ['ENVIRONMENT'], message: environment });
  if (env.NODE_ENV === 'production') {
    for (const name of PRODUCTION_REQUIRED_VARS) {
      if (!env[name]) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: `${name} is required in production`,
        });
      }
    }
  }
  if (env.THREAD_HISTORY_WARN_TOKENS >= env.THREAD_HISTORY_BLOCK_TOKENS) {
    ctx.addIssue({
      code: 'custom',
      path: ['THREAD_HISTORY_WARN_TOKENS'],
      message: 'THREAD_HISTORY_WARN_TOKENS must be below THREAD_HISTORY_BLOCK_TOKENS',
    });
  }
  // Fail fast at first config access, not at first chat request: an inkling
  // primary with no credential would otherwise serve a server whose every
  // completion fails.
  if (env.PRIMARY_BACKEND === 'inkling' && !env.INKLING_API_KEY && !env.TINKER_API_KEY) {
    ctx.addIssue({
      code: 'custom',
      path: ['PRIMARY_BACKEND'],
      message:
        'PRIMARY_BACKEND=inkling requires INKLING_API_KEY (or TINKER_API_KEY as fallback)',
    });
  }
});

export type Env = z.infer<typeof envSchema>;

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (cachedEnv) {
    return cachedEnv;
  }

  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    throw new Error(`Environment validation failed:\n${result.error.toString()}`);
  }

  cachedEnv = result.data;
  return cachedEnv;
}

/**
 * Test-only: clear the memoized env so a subsequent `getEnv()` re-parses
 * `process.env`. Needed because `getEnv()` caches the first successful parse,
 * and config-validation tests must exercise multiple env states in one file.
 * Has no effect on production behavior (only ever called from tests).
 */
export function resetEnvCache(): void {
  cachedEnv = null;
}

// For use in server-side code only
export const config = {
  get database() {
    return {
      url: getEnv().DATABASE_URL,
    };
  },

  /**
   * apps/auth, as apps/api reaches it (spec 300): its public origin, the JWT
   * issuer and audience apps/api pins, and the Origin the layer sends.
   * Throws, naming only the missing variables, when any is unset.
   */
  get authService() {
    const env = getEnv();
    const missing = AUTH_SERVICE_VARS.filter((name) => !env[name]);
    if (missing.length > 0) {
      throw new Error(`apps/auth is not configured: set ${missing.join(', ')}.`);
    }
    return {
      url: env.AUTH_URL as string,
      jwtIssuer: env.AUTH_JWT_ISSUER as string,
      jwtAudience: env.AUTH_JWT_AUDIENCE as string,
      layerOrigin: new URL(env.AUTH_LAYER_ORIGIN as string).origin,
    };
  },

  /**
   * The web app's origin, never with a trailing slash (#319). Throws, naming
   * the variable, when it is unset.
   */
  get webOrigin(): string {
    const url = getEnv().FRONTEND_URL;
    if (!url) throw new Error('The web app is not configured: set FRONTEND_URL.');
    return new URL(url).origin;
  },

  get gemini() {
    const env = getEnv();
    const project = env.GOOGLE_CLOUD_PROJECT;
    const useVertex = !!project;

    if (!useVertex && !env.GEMINI_API_KEY) {
      throw new Error(
        'Gemini is not configured: set GOOGLE_CLOUD_PROJECT (Vertex) or GEMINI_API_KEY (public API).'
      );
    }

    return {
      model: env.GEMINI_MODEL,
      fallbackModel: env.GEMINI_FALLBACK_MODEL,
      useVertex,
      apiKey: env.GEMINI_API_KEY,
      vertex: {
        project,
        location: env.GOOGLE_CLOUD_LOCATION,
        credentialsPath: env.GOOGLE_APPLICATION_CREDENTIALS,
        credentialsJson: env.GOOGLE_APPLICATION_CREDENTIALS_JSON,
      },
    };
  },

  get inkling() {
    const env = getEnv();
    return {
      apiKey: env.INKLING_API_KEY ?? env.TINKER_API_KEY,
      baseUrl: env.INKLING_BASE_URL,
      model: env.INKLING_MODEL,
      maxTokens: env.INKLING_MAX_TOKENS,
      timeoutMs: env.INKLING_TIMEOUT_MS,
    };
  },

  /** Mistral, for the evaluation model id only (#605). No `apiKey`: not configured. */
  get mistral() {
    const env = getEnv();
    return {
      apiKey: env.MISTRAL_API_KEY,
      baseUrl: env.MISTRAL_BASE_URL,
      model: env.MISTRAL_MODEL,
      maxTokens: env.MISTRAL_MAX_TOKENS,
      timeoutMs: env.MISTRAL_TIMEOUT_MS,
      reasoningEffort: env.MISTRAL_REASONING_EFFORT,
    };
  },

  /**
   * Which client serves the facilitator's PRIMARY calls (issue #95).
   * 'gemini' (default) is the supported production configuration; 'inkling'
   * is an env-gated experimentation switch that routes the whole request
   * through the OpenAI-compatible client at config.inkling.baseUrl.
   */
  get primaryBackend() {
    return getEnv().PRIMARY_BACKEND;
  },

  get tools() {
    return {
      kalemat: {
        apiKey: getEnv().KALEMAT_API_KEY,
      },
      usul: {
        apiToken: getEnv().USUL_API_TOKEN,
        baseUrl: getEnv().USUL_BASE_URL,
      },
    };
  },

  /** /v2/mcp-complete's key rollout mode (#314); `enforce` when unset. */
  get mcpCompleteKeyMode(): 'log-only' | 'enforce' {
    return getEnv().MCP_COMPLETE_KEY_MODE ?? 'enforce';
  },

  /** The service-wide per-IP cap, requests per minute (#441, Amendment A3). */
  get ipRateLimitPerMinute(): number {
    return getEnv().API_IP_RATE_LIMIT_PER_MINUTE;
  },

  /** Thread history limits in estimated tokens (issue #400). */
  get threadHistory() {
    const env = getEnv();
    return {
      warnTokens: env.THREAD_HISTORY_WARN_TOKENS,
      blockTokens: env.THREAD_HISTORY_BLOCK_TOKENS,
    };
  },

  get appVersion() {
    return {
      maintenanceMode: getEnv().MAINTENANCE_MODE,
      ios: {
        minimumBuild: getEnv().IOS_MINIMUM_BUILD_VERSION,
        latestBuild: getEnv().IOS_LATEST_BUILD_VERSION,
      },
      android: {
        minimumBuild: getEnv().ANDROID_MINIMUM_BUILD_VERSION,
        latestBuild: getEnv().ANDROID_LATEST_BUILD_VERSION,
      },
    };
  },

  get isDevelopment() {
    return getEnv().NODE_ENV === 'development';
  },

  get isProduction() {
    return getEnv().NODE_ENV === 'production';
  },
};
