import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AuthError, createAuthApi, SERVER_COPY, type AuthCopyKey } from "@/lib/auth/api";
import { authCopyText, authErrorText } from "@/lib/auth/error-text";
import {
  AccountDeleteNotSentError,
  AccountSessionEndedError,
  StorageUnavailableError,
} from "@/lib/auth/errors";
import { t } from "@/lib/i18n";

/**
 * Each auth failure's catalogue copy says, in English, exactly what its
 * `message` says (#499). With apps/auth/tests/frontend-client.test.ts
 * (the served messages are the client's, and carry the expected keys),
 * this makes the catalogue's English equal today's text, so a screen that
 * shows `t(copy.key)` instead of `message` changes nothing in English.
 */

const AUTH = "https://auth.test";
let reply: () => Response | Promise<Response>;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
const noAnswer = () => Promise.reject(new TypeError("Failed to fetch"));

beforeEach(() => {
  vi.stubGlobal("fetch", async () => reply());
});
afterEach(() => vi.unstubAllGlobals());

const api = createAuthApi({ baseUrl: AUTH, clientId: "askansari-web" });
const token = { token: "a.b.c", nonce: "n".repeat(32) };

async function failure(
  call: () => Promise<unknown>,
  answer: () => Response | Promise<Response>
): Promise<AuthError> {
  reply = answer;
  try {
    await call();
  } catch (error) {
    if (error instanceof AuthError) return error;
    throw error;
  }
  throw new Error("the call did not fail");
}

const seen = new Set<AuthCopyKey>();

/** The error carries `key`, and the key's English is its message. */
function expectCopy(error: AuthError, key: AuthCopyKey) {
  expect(error.copy?.key).toBe(key);
  expect(authCopyText(error.copy!)).toBe(error.message);
  seen.add(key);
}

describe("fixed copy: the English of each key is the message", () => {
  it.each([
    ["no answer", noAnswer, "auth:unreachable"],
    ["429", () => json(429, {}), "auth:tooMany"],
    ["503", () => json(503, {}), "auth:unavailable"],
  ] as const)("sign-in, %s", async (_label, answer, key) => {
    expectCopy(await failure(() => api.signIn("a@example.com", "pw"), answer), key);
  });

  it.each([
    ["sign-in", () => api.signIn("a@example.com", "pw"), "auth:signInFailed"],
    ["sign-up", () => api.signUp({ email: "a@example.com", password: "pw" }), "auth:signUpFailed"],
    ["token", () => api.mintJwt("s"), "auth:sessionEnded"],
    ["sign-out", () => api.signOut("s"), "auth:signOutFailed"],
    [
      "request-password-reset",
      () => api.requestPasswordReset("a@example.com"),
      "auth:resetEmailFailed",
    ],
    ["reset-password", () => api.resetPassword("tok", "pw"), "auth:resetFailed"],
    ["verify-email", () => api.verifyEmail("a@example.com", "123456"), "auth:codeFailed"],
  ] as const)("%s with no server message: its fallback", async (_label, call, key) => {
    expectCopy(await failure(call, () => json(400, {})), key);
  });
});

describe("the code step's copy (#483)", () => {
  it.each([
    ["INVALID_OTP", "auth:codeInvalid"],
    ["OTP_EXPIRED", "auth:codeExpired"],
    ["TOO_MANY_ATTEMPTS", "auth:codeTooManyTries"],
  ] as const)("%s", async (code, key) => {
    const refusal = () => json(400, { code, message: "x" });
    expectCopy(await failure(() => api.verifyEmail("a@example.com", "123456"), refusal), key);
  });

  it("an address still to be proven", async () => {
    const refusal = () => json(403, { code: "EMAIL_NOT_VERIFIED", message: "x" });
    expectCopy(await failure(() => api.signIn("a@example.com", "pw"), refusal), "auth:emailNotVerified");
  });
});

describe("provider copy (#466 section 1)", () => {
  it.each([
    ["no answer", noAnswer, "auth:unreachable"],
    ["429", () => json(429, {}), "auth:tooMany"],
    ["500", () => json(500, {}), "auth:unreachable"],
    [
      "401 OAUTH_LINK_ERROR",
      () => json(401, { code: "OAUTH_LINK_ERROR", message: "account not linked" }),
      "auth:providerEmailTaken",
    ],
    ["403 BANNED_USER", () => json(403, { code: "BANNED_USER", message: "x" }), "auth:banned"],
  ] as const)("%s", async (_label, answer, key) => {
    expectCopy(await failure(() => api.signInWithProvider("google", token), answer), key);
  });

  it.each(["google", "apple"] as const)(
    "any other refusal of %s names the provider",
    async (provider) => {
      const error = await failure(
        () => api.signInWithProvider(provider, token),
        () => json(400, {})
      );
      expect(error.copy?.params).toEqual({ provider: provider === "google" ? "Google" : "Apple" });
      expectCopy(error, "auth:providerRefused");
    }
  );
});

describe("server messages: translated only when both the code and the English are known", () => {
  it.each(SERVER_COPY.map((entry) => [entry.code, entry.message, entry.key] as const))(
    '%s "%s"',
    async (code, message, key) => {
      const error = await failure(
        () => api.signUp({ email: "a@example.com", password: "pw" }),
        () => json(400, { code, message })
      );
      expect(error.message).toBe(message);
      expectCopy(error, key);
    }
  );

  it("a known code with other words is shown as the server says it, with no copy", async () => {
    const error = await failure(
      () => api.signIn("a@example.com", "pw"),
      () => json(401, { code: "INVALID_EMAIL_OR_PASSWORD", message: "Wrong email or password" })
    );
    expect(error.copy).toBeUndefined();
    expect(authErrorText(error, "fallback")).toBe("Wrong email or password");
  });

  it("an unknown code is shown as the server says it (a weak password, say)", async () => {
    const said = "Password is too weak. Add another word or two.";
    const error = await failure(
      () => api.resetPassword("tok", "pw"),
      () => json(400, { code: "PASSWORD_TOO_WEAK", message: said })
    );
    expect(error.copy).toBeUndefined();
    expect(authErrorText(error, "fallback")).toBe(said);
  });
});

describe("every auth copy key was exercised above", () => {
  it("covers all 27 keys", () => {
    expect([...seen].sort()).toEqual(
      [
        "auth:banned",
        "auth:codeExpired",
        "auth:codeFailed",
        "auth:codeInvalid",
        "auth:codeTooManyTries",
        "auth:emailNotVerified",
        "auth:providerEmailTaken",
        "auth:providerRefused",
        "auth:resetEmailFailed",
        "auth:resetFailed",
        "auth:serverEmailTaken",
        "auth:serverInvalidEmail",
        "auth:serverInvalidEmailOrPassword",
        "auth:serverInvalidResetToken",
        "auth:serverInvalidToken",
        "auth:serverPasswordTooLong",
        "auth:serverPasswordTooShort",
        "auth:serverTokenExpired",
        "auth:serverUserExists",
        "auth:serverUserExistsUseAnother",
        "auth:sessionEnded",
        "auth:signInFailed",
        "auth:signOutFailed",
        "auth:signUpFailed",
        "auth:tooMany",
        "auth:unavailable",
        "auth:unreachable",
      ].sort()
    );
  });
});

describe("the account errors and the storage error", () => {
  it("the delete-account errors: their key says their message", () => {
    for (const error of [new AccountSessionEndedError(), new AccountDeleteNotSentError()]) {
      expect(t(error.copy.key)).toBe(error.message);
    }
  });

  it("the storage error: its key says its message, and the sheet shows it", () => {
    const error = new StorageUnavailableError();
    expect(t(error.copy.key)).toBe(error.message);
    expect(authErrorText(error, "fallback")).toBe(error.message);
  });

  it("a throw that is no Error shows the fallback", () => {
    expect(authErrorText("boom", "fallback")).toBe("fallback");
  });
});
