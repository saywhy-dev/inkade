export type MobileErrorTranslationKey =
  | "common.unknownError"
  | "mobile.connect.cleartextBlockedHint"
  | "mobile.connect.networkUnreachableHint"
  | "mobile.offline.errorSessionExpired"
  | "mobile.offline.errorPermissionDenied"
  | "mobile.offline.errorServerUnavailable";

export type UnknownErrorTranslator = (key: MobileErrorTranslationKey) => string;

const CLEARTEXT_ERROR_RE = /cleartext|unknownserviceexception|network security policy/i;
const NETWORK_UNREACHABLE_RE =
  /failed to fetch|network request failed|econnrefused|econnreset|etimedout|timed out|unable to resolve host|failed to connect/i;
const SESSION_EXPIRED_ERROR_RE = /\b401\b|session[_\s]expired|token[_\s]revoked|unauthorized/i;
const PERMISSION_DENIED_ERROR_RE =
  /\b403\b|permission denied|scope[_\s]denied|hard delete forbidden/i;
const SERVER_UNAVAILABLE_ERROR_RE =
  /\b50[0234]\b|internal server error|service unavailable|bad gateway|gateway timeout/i;

function readErrorStatusAndCode(error: unknown): {
  readonly status?: number | undefined;
  readonly code?: string | undefined;
} {
  if (!error || typeof error !== "object") return {};
  const record = error as { readonly status?: unknown; readonly code?: unknown };
  return {
    status: typeof record.status === "number" ? record.status : undefined,
    code: typeof record.code === "string" ? record.code.toUpperCase() : undefined,
  };
}

/**
 * Formats an unknown thrown error into a user-displayable message using `@inkade/i18n` fallback
 * (or optional context-specific `fallbackKey`) and maps raw Android/fetch transport and HTTP
 * auth/scope/server exceptions into concise, localized hints.
 */
export function formatErrorMessage<K extends string = MobileErrorTranslationKey>(
  error: unknown,
  t: (key: MobileErrorTranslationKey | K) => string,
  fallbackKey?: K,
): string {
  const { status, code } = readErrorStatusAndCode(error);
  if (
    status === 401 ||
    code === "SESSION_EXPIRED" ||
    code === "UNAUTHORIZED" ||
    code === "TOKEN_REVOKED"
  ) {
    return t("mobile.offline.errorSessionExpired");
  }
  if (
    status === 403 ||
    code === "FORBIDDEN" ||
    code === "SCOPE_DENIED" ||
    code === "PERMISSION_DENIED"
  ) {
    return t("mobile.offline.errorPermissionDenied");
  }
  if (status !== undefined && status >= 500 && status <= 599) {
    return t("mobile.offline.errorServerUnavailable");
  }

  let raw = "";
  if (error instanceof Error && error.message.trim().length > 0) {
    raw = error.message.trim();
  } else if (typeof error === "string" && error.trim().length > 0) {
    raw = error.trim();
  }
  if (!raw) {
    return t(fallbackKey ?? "common.unknownError");
  }
  if (CLEARTEXT_ERROR_RE.test(raw)) {
    return t("mobile.connect.cleartextBlockedHint");
  }
  if (NETWORK_UNREACHABLE_RE.test(raw)) {
    return t("mobile.connect.networkUnreachableHint");
  }
  if (SESSION_EXPIRED_ERROR_RE.test(raw)) {
    return t("mobile.offline.errorSessionExpired");
  }
  if (PERMISSION_DENIED_ERROR_RE.test(raw)) {
    return t("mobile.offline.errorPermissionDenied");
  }
  if (SERVER_UNAVAILABLE_ERROR_RE.test(raw)) {
    return t("mobile.offline.errorServerUnavailable");
  }
  return raw;
}
