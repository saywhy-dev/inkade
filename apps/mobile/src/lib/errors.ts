export type MobileErrorTranslationKey =
  | "common.unknownError"
  | "mobile.connect.cleartextBlockedHint"
  | "mobile.connect.networkUnreachableHint";

export type UnknownErrorTranslator = (key: MobileErrorTranslationKey) => string;

const CLEARTEXT_ERROR_RE = /cleartext|unknownserviceexception|network security policy/i;
const NETWORK_UNREACHABLE_RE =
  /failed to fetch|network request failed|econnrefused|econnreset|etimedout|timed out|unable to resolve host|failed to connect/i;

/**
 * Formats an unknown thrown error into a user-displayable message using `@inkade/i18n` fallback
 * and maps raw Android/fetch transport exceptions into concise, actionable hints.
 */
export function formatErrorMessage(error: unknown, t: UnknownErrorTranslator): string {
  let raw = "";
  if (error instanceof Error && error.message.trim().length > 0) {
    raw = error.message.trim();
  } else if (typeof error === "string" && error.trim().length > 0) {
    raw = error.trim();
  }
  if (!raw) {
    return t("common.unknownError");
  }
  if (CLEARTEXT_ERROR_RE.test(raw)) {
    return t("mobile.connect.cleartextBlockedHint");
  }
  if (NETWORK_UNREACHABLE_RE.test(raw)) {
    return t("mobile.connect.networkUnreachableHint");
  }
  return raw;
}
