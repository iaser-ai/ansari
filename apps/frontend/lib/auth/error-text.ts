import { AuthError, type AuthCopy, type AuthCopyKey } from "@/lib/auth/api";
import { StorageUnavailableError } from "@/lib/auth/errors";
import { t } from "@/lib/i18n";

/**
 * Each auth copy key, read in the language in force. One literal key per
 * entry, so `tsc` checks every key and its placeholders against the
 * catalogue; the `Record` makes the list exhaustive over `AuthCopyKey`.
 */
const AUTH_COPY: Record<AuthCopyKey, (params: AuthCopy["params"]) => string> = {
  "auth:banned": () => t("auth:banned"),
  "auth:codeExpired": () => t("auth:codeExpired"),
  "auth:codeFailed": () => t("auth:codeFailed"),
  "auth:codeInvalid": () => t("auth:codeInvalid"),
  "auth:codeTooManyTries": () => t("auth:codeTooManyTries"),
  "auth:emailNotVerified": () => t("auth:emailNotVerified"),
  "auth:providerEmailTaken": () => t("auth:providerEmailTaken"),
  "auth:providerRefused": (params) =>
    t("auth:providerRefused", { provider: params?.provider ?? "" }),
  "auth:resetEmailFailed": () => t("auth:resetEmailFailed"),
  "auth:resetFailed": () => t("auth:resetFailed"),
  "auth:serverEmailTaken": () => t("auth:serverEmailTaken"),
  "auth:serverInvalidEmail": () => t("auth:serverInvalidEmail"),
  "auth:serverInvalidEmailOrPassword": () => t("auth:serverInvalidEmailOrPassword"),
  "auth:serverInvalidResetToken": () => t("auth:serverInvalidResetToken"),
  "auth:serverInvalidToken": () => t("auth:serverInvalidToken"),
  "auth:serverPasswordTooLong": () => t("auth:serverPasswordTooLong"),
  "auth:serverPasswordTooShort": () => t("auth:serverPasswordTooShort"),
  "auth:serverTokenExpired": () => t("auth:serverTokenExpired"),
  "auth:serverUserExists": () => t("auth:serverUserExists"),
  "auth:serverUserExistsUseAnother": () => t("auth:serverUserExistsUseAnother"),
  "auth:sessionEnded": () => t("auth:sessionEnded"),
  "auth:signInFailed": () => t("auth:signInFailed"),
  "auth:signOutFailed": () => t("auth:signOutFailed"),
  "auth:signUpFailed": () => t("auth:signUpFailed"),
  "auth:tooMany": () => t("auth:tooMany"),
  "auth:unavailable": () => t("auth:unavailable"),
  "auth:unreachable": () => t("auth:unreachable"),
};

/** An auth copy, in the interface's language. */
export function authCopyText(copy: AuthCopy): string {
  return AUTH_COPY[copy.key](copy.params);
}

/**
 * The text a screen shows for a failed auth call (#499): the error's
 * catalogue copy, in the interface's language, when it has one; otherwise
 * its English `message` (a server message this client does not know);
 * otherwise `fallback`, for a throw that is not an `Error` at all.
 */
export function authErrorText(error: unknown, fallback: string): string {
  if (error instanceof AuthError && error.copy) return authCopyText(error.copy);
  if (error instanceof StorageUnavailableError) return t("errors:storageUnavailable");
  return error instanceof Error ? error.message : fallback;
}
