import {
  ERROR_METADATA,
  type InkadeErrorCategory,
  type InkadeErrorCode,
} from "@inkade/core";
import { isUnknownWriteOutcome } from "@inkade/sdk";

export type MobileErrorTranslationKey =
  | "common.unknownError"
  | "mobile.connect.cleartextBlockedHint"
  | "mobile.connect.networkUnreachableHint"
  | "mobile.offline.errorSessionExpired"
  | "mobile.offline.errorPermissionDenied"
  | "mobile.offline.errorServerUnavailable"
  | "mobile.offline.errorUnknownWriteOutcome"
  | "mobile.offline.errorConflict"
  | "mobile.offline.errorValidation"
  | "mobile.offline.errorTimeout"
  | "mobile.offline.errorNotFound"
  | "mobile.offline.errorRateLimited"
  | "mobile.offline.errorProtocolMismatch"
  | "mobile.offline.errorStorageLocked"
  | "mobile.offline.errorStorageFull";

export type UnknownErrorTranslator = (key: MobileErrorTranslationKey) => string;

export interface MobileResolvedUserFacingError {
  readonly code: string;
  readonly category: InkadeErrorCategory | "unknown";
  readonly userMessage: string;
  readonly technicalDetail?: string | undefined;
  readonly isUnknownWriteOutcome: boolean;
  readonly allowBlindRetry: boolean;
}

export interface ResolveMobileErrorOptions<K extends string = MobileErrorTranslationKey> {
  readonly fallbackKey?: K | undefined;
  readonly isWriteOperation?: boolean | undefined;
}

const MAX_MOBILE_DETAIL_CHARS = 800;
const REDACT_STOP_MARKER =
  "(?!\\s+(?:Bearer\\s+\\[REDACTED\\]|\\[REDACTED_TOKEN\\]|\\[PATH\\]|\\[STACK_FRAME\\]))";

const MOBILE_REDACTION_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]"],
  [/\bink_(?:emb_)?[A-Za-z0-9_-]{6,}\b/g, "[REDACTED_TOKEN]"],
  [/((?:authorization|cookie|set-cookie|x-inkade-sidecar-secret|x-api-key)\s*[:=]\s*)([^\r\n;,"'}\]]+)/gi, "$1[REDACTED]"],
  [/([?&](?:token|access_token|embedTicket|ticket|secret|password|key|cookie)=)([^&#\s"']+)/gi, "$1[REDACTED]"],
  [/("(?:token|accessToken|password|currentPassword|newPassword|secret|cookie|authorization)"\s*:\s*")([^"]*)(")/gi, "$1[REDACTED]$3"],
  [/\/(?:Users|home|var|tmp|opt)\/[^\s):"'`,;]+/g, "[PATH]"],
  [/[A-Za-z]:\\[^\s):"'`,;]+/g, "[PATH]"],
  [/^([ \t]*)at\s+[^\r\n]+:\d+:\d+\)?[ \t]*$/gm, "$1at [STACK_FRAME]"],
  [new RegExp(`\\bSQLITE_[A-Z0-9_]+\\b(?:${REDACT_STOP_MARKER}[^\\r\\n;])*`, "g"), "[SQL]"],
  [new RegExp(`\\b(?:SQLite|UNIQUE|FOREIGN KEY|NOT NULL|CHECK)\\s+constraint\\s+failed\\b(?:${REDACT_STOP_MARKER}[^\\r\\n;])*`, "gi"), "[SQL]"],
  [new RegExp(`\\b(?:SELECT|DELETE)\\b(?:${REDACT_STOP_MARKER}[^\\r\\n;])*\\bFROM\\b(?:${REDACT_STOP_MARKER}[^\\r\\n;])*`, "gi"), "[SQL]"],
  [new RegExp(`\\bINSERT\\s+INTO\\b(?:${REDACT_STOP_MARKER}[^\\r\\n;])*`, "gi"), "[SQL]"],
  [new RegExp(`\\bUPDATE\\b(?:${REDACT_STOP_MARKER}[^\\r\\n;])*\\bSET\\b(?:${REDACT_STOP_MARKER}[^\\r\\n;])*`, "gi"), "[SQL]"],
];

const CLEARTEXT_ERROR_RE = /cleartext|unknownserviceexception|network security policy/i;
const NETWORK_UNREACHABLE_RE =
  /failed to fetch|network request failed|econnrefused|econnreset|etimedout|unable to resolve host|failed to connect|offline/i;
const TIMEOUT_ERROR_RE = /signal timed out|request timed out|gateway timeout|\b504\b|\b408\b|timed out|timeout|aborted/i;
const SESSION_EXPIRED_ERROR_RE = /\b401\b|session[_\s]expired|token[_\s]revoked|unauthorized/i;
const PERMISSION_DENIED_ERROR_RE =
  /\b403\b|permission denied|scope[_\s]denied|hard delete forbidden|forbidden/i;
const NOT_FOUND_ERROR_RE = /\b404\b|not found/i;
const CONFLICT_ERROR_RE = /\b409\b|\b412\b|version[_\s]conflict|conflict/i;
const VALIDATION_ERROR_RE = /\b400\b|\b422\b|\b413\b|validation[_\s]error|payload[_\s]too[_\s]large/i;
const RATE_LIMITED_ERROR_RE = /\b429\b|rate[_\s]limit|too many requests/i;
const PROTOCOL_MISMATCH_RE =
  /protocol_version_mismatch|protocol version mismatch|legacy_outbox_mutations|legacy_pending_blobs|legacy_uncommitted_drafts/i;
const STORAGE_LOCKED_RE = /storage_locked|opfs|locked by another|nomodificationallowed/i;
const STORAGE_FULL_RE = /quotaexceeded|quota exceeded|storage_quota_exceeded/i;
const SERVER_UNAVAILABLE_ERROR_RE =
  /\b50[023]\b|internal server error|service unavailable|bad gateway/i;

function isCoreErrorCode(code: string): code is InkadeErrorCode {
  return Object.hasOwn(ERROR_METADATA, code);
}

export function redactMobileTechnicalDetail(raw: string): string {
  let sanitized = raw.trim();
  for (const [pattern, replacement] of MOBILE_REDACTION_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }
  return sanitized.length > MAX_MOBILE_DETAIL_CHARS
    ? `${sanitized.slice(0, MAX_MOBILE_DETAIL_CHARS)}…`
    : sanitized;
}

function readErrorSignals(error: unknown): {
  readonly status?: number | undefined;
  readonly code?: string | undefined;
  readonly name?: string | undefined;
  readonly rawMessage: string;
} {
  if (typeof error === "string") {
    return { rawMessage: error.trim() };
  }
  if (!error || typeof error !== "object") {
    return { rawMessage: "" };
  }
  const record = error as {
    readonly status?: unknown;
    readonly code?: unknown;
    readonly name?: unknown;
    readonly message?: unknown;
  };
  let rawMessage = "";
  if (typeof record.message === "string") {
    rawMessage = record.message.trim();
  }
  return {
    status: typeof record.status === "number" ? record.status : undefined,
    code: typeof record.code === "string" && record.code.trim() ? record.code.trim().toUpperCase() : undefined,
    name: typeof record.name === "string" ? record.name : undefined,
    rawMessage,
  };
}

const EXTRA_KNOWN_MOBILE_CODES: ReadonlySet<string> = new Set([
  "SCOPE_DENIED",
  "PERMISSION_DENIED",
  "PAYLOAD_TOO_LARGE",
  "BLOB_NOT_FOUND",
  "STORAGE_LOCKED",
  "OPFS_LOCKED",
  "STORAGE_QUOTA_EXCEEDED",
  "QUOTA_EXCEEDED",
  "TIMEOUT",
  "NETWORK_ERROR",
  "CLEARTEXT",
]);

const MOBILE_STATUS_CODE_MAP: Readonly<Record<number, string>> = {
  0: "NETWORK_ERROR",
  400: "VALIDATION_ERROR",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  408: "TIMEOUT",
  409: "CONFLICT",
  412: "VERSION_CONFLICT",
  413: "PAYLOAD_TOO_LARGE",
  422: "INVALID_PARENT_CYCLE",
  429: "RATE_LIMITED",
  504: "TIMEOUT",
};

const MOBILE_MESSAGE_CODE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [PROTOCOL_MISMATCH_RE, "PROTOCOL_VERSION_MISMATCH"],
  [CLEARTEXT_ERROR_RE, "CLEARTEXT"],
  [STORAGE_FULL_RE, "STORAGE_QUOTA_EXCEEDED"],
  [STORAGE_LOCKED_RE, "STORAGE_LOCKED"],
  [SESSION_EXPIRED_ERROR_RE, "UNAUTHORIZED"],
  [PERMISSION_DENIED_ERROR_RE, "FORBIDDEN"],
  [NOT_FOUND_ERROR_RE, "NOT_FOUND"],
  [CONFLICT_ERROR_RE, "CONFLICT"],
  [VALIDATION_ERROR_RE, "VALIDATION_ERROR"],
  [RATE_LIMITED_ERROR_RE, "RATE_LIMITED"],
  [TIMEOUT_ERROR_RE, "TIMEOUT"],
  [SERVER_UNAVAILABLE_ERROR_RE, "INTERNAL_ERROR"],
  [NETWORK_UNREACHABLE_RE, "NETWORK_ERROR"],
];

function classifyMobileCodeByStatus(status: number | undefined): string | null {
  if (status === undefined) return null;
  if (Object.hasOwn(MOBILE_STATUS_CODE_MAP, status)) {
    return MOBILE_STATUS_CODE_MAP[status] ?? null;
  }
  return status >= 500 ? "INTERNAL_ERROR" : null;
}

function classifyMobileCodeByMessage(rawMessage: string): string {
  if (!rawMessage) return "UNKNOWN";
  for (const [pattern, mapped] of MOBILE_MESSAGE_CODE_PATTERNS) {
    if (pattern.test(rawMessage)) return mapped;
  }
  return "UNKNOWN";
}

function classifyMobileErrorCode(
  signals: ReturnType<typeof readErrorSignals>,
): string {
  const { status, code, name, rawMessage } = signals;
  if (code && (isCoreErrorCode(code) || EXTRA_KNOWN_MOBILE_CODES.has(code))) {
    return code;
  }
  if (name === "AbortError" || name === "TimeoutError") return "TIMEOUT";
  const byStatus = classifyMobileCodeByStatus(status);
  if (byStatus !== null) return byStatus;
  return classifyMobileCodeByMessage(rawMessage);
}

function resolveCategory(code: string): InkadeErrorCategory | "unknown" {
  if (isCoreErrorCode(code)) {
    return ERROR_METADATA[code].category;
  }
  switch (code) {
    case "SCOPE_DENIED":
    case "PERMISSION_DENIED":
      return "auth";
    case "BLOB_NOT_FOUND":
      return "not_found";
    case "PAYLOAD_TOO_LARGE":
    case "STORAGE_QUOTA_EXCEEDED":
    case "QUOTA_EXCEEDED":
    case "CLEARTEXT":
      return "permanent";
    case "STORAGE_LOCKED":
    case "OPFS_LOCKED":
    case "TIMEOUT":
    case "NETWORK_ERROR":
      return "retryable";
    default:
      return "unknown";
  }
}

function resolveUnknownOutcome(
  error: unknown,
  signals: ReturnType<typeof readErrorSignals>,
  code: string,
): boolean {
  if (isUnknownWriteOutcome(error)) return true;
  if (
    signals.status === 0 ||
    signals.status === 408 ||
    signals.status === 502 ||
    signals.status === 503 ||
    signals.status === 504 ||
    (signals.status !== undefined && signals.status >= 500)
  ) {
    return true;
  }
  if (isCoreErrorCode(code) && ERROR_METADATA[code].outcomeMayBeUnknown) {
    return true;
  }
  return code === "TIMEOUT" || code === "NETWORK_ERROR";
}

function resolveMessageKey(
  code: string,
  unknownOutcome: boolean,
  isWriteOperation: boolean,
): MobileErrorTranslationKey | null {
  if (code === "UNAUTHORIZED" || code === "SESSION_EXPIRED" || code === "TOKEN_REVOKED") {
    return "mobile.offline.errorSessionExpired";
  }
  if (
    code === "FORBIDDEN" ||
    code === "SCOPE_DENIED" ||
    code === "PERMISSION_DENIED" ||
    code === "HARD_DELETE_BLOCKED"
  ) {
    return "mobile.offline.errorPermissionDenied";
  }
  if (code === "NOT_FOUND" || code === "SECTION_NOT_FOUND" || code === "BLOB_NOT_FOUND") {
    return "mobile.offline.errorNotFound";
  }
  if (code === "CONFLICT" || code === "VERSION_CONFLICT") {
    return "mobile.offline.errorConflict";
  }
  if (code === "VALIDATION_ERROR" || code === "INVALID_PARENT_CYCLE" || code === "PAYLOAD_TOO_LARGE") {
    return "mobile.offline.errorValidation";
  }
  if (code === "RATE_LIMITED") return "mobile.offline.errorRateLimited";
  if (code === "PROTOCOL_VERSION_MISMATCH") return "mobile.offline.errorProtocolMismatch";
  if (code === "STORAGE_LOCKED" || code === "OPFS_LOCKED") return "mobile.offline.errorStorageLocked";
  if (code === "STORAGE_QUOTA_EXCEEDED" || code === "QUOTA_EXCEEDED") return "mobile.offline.errorStorageFull";
  if (code === "CLEARTEXT") return "mobile.connect.cleartextBlockedHint";
  if (isWriteOperation && unknownOutcome) return "mobile.offline.errorUnknownWriteOutcome";
  if (code === "TIMEOUT") return "mobile.offline.errorTimeout";
  if (code === "NETWORK_ERROR") return "mobile.connect.networkUnreachableHint";
  if (code === "INTERNAL_ERROR") return "mobile.offline.errorServerUnavailable";
  return null;
}

function buildTechnicalDetail(
  signals: ReturnType<typeof readErrorSignals>,
  userMessage: string,
): string | undefined {
  const parts: string[] = [];
  if (signals.status !== undefined) parts.push(`HTTP ${signals.status}`);
  if (signals.code) parts.push(signals.code);
  if (signals.rawMessage) parts.push(signals.rawMessage);
  else if (signals.name && signals.name !== "Error") parts.push(signals.name);
  const redacted = redactMobileTechnicalDetail(parts.join(" · "));
  if (!redacted || redacted === userMessage) return undefined;
  return redacted;
}

/**
 * Classifies any mobile error directly via `@inkade/core` `ERROR_METADATA` and `@inkade/sdk`
 * `isUnknownWriteOutcome`, keeping primary copy localized and technical details redacted.
 */
export function resolveMobileUserFacingError<K extends string = MobileErrorTranslationKey>(
  error: unknown,
  t: (key: MobileErrorTranslationKey | K) => string,
  options?: ResolveMobileErrorOptions<K>,
): MobileResolvedUserFacingError {
  const signals = readErrorSignals(error);
  const code = classifyMobileErrorCode(signals);
  const category = resolveCategory(code);
  const unknownOutcome = resolveUnknownOutcome(error, signals, code);
  const isWriteOperation = options?.isWriteOperation === true;
  let allowBlindRetry = false;
  if (!unknownOutcome) {
    allowBlindRetry = isCoreErrorCode(code)
      ? ERROR_METADATA[code].retryable
      : code === "STORAGE_LOCKED" || code === "OPFS_LOCKED";
  }
  const messageKey = resolveMessageKey(code, unknownOutcome, isWriteOperation);
  const userMessage = messageKey
    ? t(messageKey)
    : t(options?.fallbackKey ?? "common.unknownError");
  const technicalDetail = buildTechnicalDetail(signals, userMessage);

  return {
    code,
    category,
    userMessage,
    ...(technicalDetail ? { technicalDetail } : {}),
    isUnknownWriteOutcome: unknownOutcome,
    allowBlindRetry,
  };
}

/**
 * Formats an unknown thrown error into a strictly localized user-displayable message,
 * never exposing raw `error.message`, SQL errors, paths, or stack frames.
 */
export function formatErrorMessage<K extends string = MobileErrorTranslationKey>(
  error: unknown,
  t: (key: MobileErrorTranslationKey | K) => string,
  fallbackKey?: K,
): string {
  return resolveMobileUserFacingError(error, t, { fallbackKey }).userMessage;
}
