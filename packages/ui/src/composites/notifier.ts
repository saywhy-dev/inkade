import { t } from "@inkade/i18n";
import type React from "react";
import { toastManager } from "../control-ui/adapters/inkade-toast.tsx";

export interface ToastManagerLike {
  add: typeof toastManager.add;
  close: typeof toastManager.close;
}

export interface UndoToastActionOptions {
  readonly title: string;
  readonly description?:
    | React.ReactNode
    | ((helpers: { readonly close: () => void }) => React.ReactNode)
    | undefined;
  readonly onUndo: () => Promise<void> | void;
  readonly undoLabel?: string | undefined;
  readonly undoErrorTitle?: string | undefined;
  readonly timeout?: number | undefined;
}

export interface ActionToastOptions {
  readonly title: string;
  readonly description?:
    | React.ReactNode
    | ((helpers: { readonly close: () => void }) => React.ReactNode)
    | undefined;
  readonly actionLabel: string;
  readonly onAction: () => void;
  readonly type?: "info" | "success" | "warning" | undefined;
  readonly timeout?: number | undefined;
}

export interface InkadeNotifier {
  success(title: string, description?: string): void;
  info(title: string, description?: string): void;
  warning(title: string, description?: string): void;
  error(title: string, error?: unknown): void;
  withAction(options: ActionToastOptions): void;
  withUndo(options: UndoToastActionOptions): void;
}

// Private channel so presentUserFacingError emits already-localized descriptions on
// createInkadeNotifier instances without double-classifying them or exposing a raw-string bypass.
const TRUSTED_ERROR_EMITTERS = new WeakMap<
  InkadeNotifier,
  (title: string, description: string | undefined) => void
>();

function resolveErrorToastDescription(
  title: string,
  error?: unknown,
  fallbackDescription?: string,
  isWriteOperation?: boolean,
): string | undefined {
  if (error === undefined || error === null) {
    return fallbackDescription;
  }
  if (typeof error === "string") {
    const trimmed = error.trim();
    if (trimmed.length === 0) return fallbackDescription;
    if (classifyErrorCode(trimmed) !== "UNKNOWN") {
      return resolveUserFacingError(trimmed, { title, fallbackDescription, isWriteOperation }).description;
    }
    return fallbackDescription ?? String(t("errors.unknown"));
  }
  return resolveUserFacingError(error, { title, fallbackDescription, isWriteOperation }).description;
}

function resolveDescription(
  description:
    | React.ReactNode
    | ((helpers: { readonly close: () => void }) => React.ReactNode)
    | undefined,
  close: () => void,
): React.ReactNode | undefined {
  return typeof description === "function" ? description({ close }) : description;
}

/**
 * Creates a unified toast notifier bound to the given Control UI toast manager.
 * Guarantees consistent durations, error `title + description` structure, and
 * close-on-click behavior for action/undo buttons.
 */
export function createInkadeNotifier(manager: ToastManagerLike = toastManager): InkadeNotifier {
  const emitErrorToast = (title: string, description: string | undefined): void => {
    manager.add({
      title,
      ...(description ? { description } : {}),
      type: "error",
      timeout: 5000,
    });
  };
  const showError = (title: string, error?: unknown): void => {
    emitErrorToast(title, resolveErrorToastDescription(title, error));
  };

  const notifier: InkadeNotifier = {
    success: (title, description) => {
      manager.add({
        title,
        ...(description ? { description } : {}),
        type: "success",
        timeout: 3000,
      });
    },
    info: (title, description) => {
      manager.add({
        title,
        ...(description ? { description } : {}),
        type: "info",
        timeout: 4000,
      });
    },
    warning: (title, description) => {
      manager.add({
        title,
        ...(description ? { description } : {}),
        type: "warning",
        timeout: 6000,
      });
    },
    error: showError,
    withAction: (options) => {
      const { title, description, actionLabel, onAction, type = "success", timeout = 6000 } = options;
      let toastId = "";
      const close = () => {
        if (toastId) manager.close(toastId);
      };
      const resolvedDescription = resolveDescription(description, close);
      toastId = manager.add({
        title,
        ...(resolvedDescription !== undefined ? { description: resolvedDescription } : {}),
        type,
        timeout,
        actionProps: {
          children: actionLabel,
          onClick: () => {
            close();
            onAction();
          },
        },
      });
    },
    withUndo: (options) => {
      const { title, description, onUndo, undoLabel, undoErrorTitle, timeout = 5000 } = options;
      let toastId = "";
      const close = () => {
        if (toastId) manager.close(toastId);
      };
      const resolvedDescription = resolveDescription(description, close);
      toastId = manager.add({
        title,
        ...(resolvedDescription !== undefined ? { description: resolvedDescription } : {}),
        type: "info",
        timeout,
        actionProps: {
          children: undoLabel ?? t("common.undo"),
          onClick: () => {
            close();
            void Promise.resolve(onUndo()).catch((err: unknown) => {
              const undoTitle = undoErrorTitle ?? t("common.undoFailed");
              emitErrorToast(
                undoTitle,
                resolveErrorToastDescription(undoTitle, err, t("common.pleaseRetry"), true),
              );
            });
          },
        },
      });
    },
  };
  TRUSTED_ERROR_EMITTERS.set(notifier, emitErrorToast);
  return notifier;
}

export interface PresentUserFacingErrorOptions {
  /** Localized action context title (e.g. "Failed to save note"). Defaults to localized generic title. */
  readonly title?: string | undefined;
  /** Safe localized fallback description used ONLY when error cannot be mapped to a known error code/category. */
  readonly fallbackDescription?: string | undefined;
  /** True only for mutating requests where timeout/network/5xx may have committed server-side. */
  readonly isWriteOperation?: boolean | undefined;
  readonly notifier?: InkadeNotifier | undefined;
  readonly manager?: ToastManagerLike | undefined;
}

export const UI_ERROR_CATEGORIES = [
  "retryable",
  "permanent",
  "protocol",
  "auth",
  "conflict",
  "not_found",
] as const;

export type UiErrorCategory = (typeof UI_ERROR_CATEGORIES)[number];

export const ERROR_CATEGORY_KEY_MAP = {
  retryable: "errors.category.retryable",
  permanent: "errors.category.permanent",
  protocol: "errors.category.protocol",
  auth: "errors.category.auth",
  conflict: "errors.category.conflict",
  not_found: "errors.category.not_found",
} as const satisfies Readonly<Record<UiErrorCategory, string>>;

export interface UiErrorMetadata {
  readonly category: UiErrorCategory;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly permanentSyncRejection: boolean;
  readonly outcomeMayBeUnknown: boolean;
}

export interface ResolvedUserFacingError {
  readonly code: string;
  readonly category: UiErrorCategory | "unknown";
  readonly title: string;
  readonly description: string;
  readonly userMessage: string;
  readonly technicalDetail?: string | undefined;
  readonly isUnknownWriteOutcome: boolean;
  readonly allowBlindRetry: boolean;
}

// Kept locally because @inkade/ui must not import @inkade/core (ui-pure-of-domain-and-router).
// 1:1 parity with @inkade/core ERROR_METADATA / ERROR_HTTP_STATUS is locked by error-metadata-parity.test.ts.
export const UI_ERROR_CODE_METADATA = {
  UNAUTHORIZED: { category: "auth", httpStatus: 401, retryable: false, permanentSyncRejection: true, outcomeMayBeUnknown: false },
  SESSION_EXPIRED: { category: "auth", httpStatus: 401, retryable: false, permanentSyncRejection: true, outcomeMayBeUnknown: false },
  TOKEN_REVOKED: { category: "auth", httpStatus: 401, retryable: false, permanentSyncRejection: true, outcomeMayBeUnknown: false },
  FORBIDDEN: { category: "auth", httpStatus: 403, retryable: false, permanentSyncRejection: true, outcomeMayBeUnknown: false },
  HARD_DELETE_BLOCKED: { category: "auth", httpStatus: 403, retryable: false, permanentSyncRejection: true, outcomeMayBeUnknown: false },
  NOT_FOUND: { category: "not_found", httpStatus: 404, retryable: false, permanentSyncRejection: true, outcomeMayBeUnknown: false },
  SECTION_NOT_FOUND: { category: "not_found", httpStatus: 404, retryable: false, permanentSyncRejection: true, outcomeMayBeUnknown: false },
  VALIDATION_ERROR: { category: "permanent", httpStatus: 400, retryable: false, permanentSyncRejection: true, outcomeMayBeUnknown: false },
  PAYLOAD_TOO_LARGE: { category: "permanent", httpStatus: 413, retryable: false, permanentSyncRejection: true, outcomeMayBeUnknown: false },
  INVALID_PARENT_CYCLE: { category: "permanent", httpStatus: 422, retryable: false, permanentSyncRejection: true, outcomeMayBeUnknown: false },
  CONFLICT: { category: "conflict", httpStatus: 409, retryable: false, permanentSyncRejection: true, outcomeMayBeUnknown: false },
  VERSION_CONFLICT: { category: "conflict", httpStatus: 409, retryable: false, permanentSyncRejection: true, outcomeMayBeUnknown: false },
  RATE_LIMITED: { category: "retryable", httpStatus: 429, retryable: true, permanentSyncRejection: false, outcomeMayBeUnknown: false },
  PROTOCOL_VERSION_MISMATCH: { category: "protocol", httpStatus: 400, retryable: false, permanentSyncRejection: true, outcomeMayBeUnknown: false },
  INTERNAL_ERROR: { category: "retryable", httpStatus: 500, retryable: true, permanentSyncRejection: false, outcomeMayBeUnknown: true },
} as const satisfies Readonly<Record<string, UiErrorMetadata>>;

const CLIENT_ERROR_CODE_CATEGORIES: Readonly<Record<string, UiErrorCategory>> = {
  SCOPE_DENIED: "auth",
  BLOB_NOT_FOUND: "not_found",
  NETWORK_ERROR: "retryable",
  TIMEOUT: "retryable",
  SYNC_TIMEOUT: "retryable",
  GROUP_ABORTED: "retryable",
  CONFLICT_DUPLICATED_DEPENDENCY: "conflict",
  CONFLICT_DISCARDED_DEPENDENCY: "conflict",
  OPFS_LOCKED: "retryable",
  STORAGE_LOCKED: "retryable",
  STORAGE_QUOTA_EXCEEDED: "permanent",
  QUOTA_EXCEEDED: "permanent",
  WASM_INIT_FAILED: "permanent",
};

const UNKNOWN_OUTCOME_CLIENT_CODES: ReadonlySet<string> = new Set([
  "INTERNAL_ERROR",
  "TIMEOUT",
  "SYNC_TIMEOUT",
  "NETWORK_ERROR",
]);

const RETRYABLE_CLIENT_CODES: ReadonlySet<string> = new Set([
  "NETWORK_ERROR",
  "TIMEOUT",
  "SYNC_TIMEOUT",
  "OPFS_LOCKED",
  "STORAGE_LOCKED",
  "GROUP_ABORTED",
]);

// Kept locally because @inkade/ui must not import @inkade/core (ui-pure-of-domain-and-router).
// Parity with @inkade/core ERROR_METADATA / ERROR_HTTP_STATUS is locked by error-metadata-parity.test.ts.
export const ERROR_CODE_KEY_MAP = {
  UNAUTHORIZED: "errors.unauthorized",
  SESSION_EXPIRED: "errors.sessionExpired",
  TOKEN_REVOKED: "errors.tokenRevoked",
  FORBIDDEN: "errors.forbidden",
  SCOPE_DENIED: "common.errorScopeDenied",
  NOT_FOUND: "errors.notFound",
  BLOB_NOT_FOUND: "common.errorBlobNotFound",
  VALIDATION_ERROR: "errors.validationError",
  CONFLICT: "errors.conflict",
  VERSION_CONFLICT: "errors.versionConflict",
  INVALID_PARENT_CYCLE: "errors.invalidParentCycle",
  SECTION_NOT_FOUND: "errors.sectionNotFound",
  HARD_DELETE_BLOCKED: "errors.hardDeleteBlocked",
  PAYLOAD_TOO_LARGE: "common.errorPayloadTooLarge",
  RATE_LIMITED: "errors.rateLimited",
  PROTOCOL_VERSION_MISMATCH: "errors.protocolVersionMismatch",
  INTERNAL_ERROR: "errors.internalError",
  NETWORK_ERROR: "errors.networkError",
  TIMEOUT: "errors.timeout",
  SYNC_TIMEOUT: "common.errorSyncTimeout",
  GROUP_ABORTED: "common.errorGroupAborted",
  CONFLICT_DUPLICATED_DEPENDENCY: "common.errorConflictDependency",
  CONFLICT_DISCARDED_DEPENDENCY: "common.errorConflictDependency",
  OPFS_LOCKED: "errors.storageLocked",
  STORAGE_LOCKED: "errors.storageLocked",
  STORAGE_QUOTA_EXCEEDED: "errors.storageQuotaExceeded",
  QUOTA_EXCEEDED: "errors.storageQuotaExceeded",
  WASM_INIT_FAILED: "errors.storageInitFailed",
} as const;

const HTTP_STATUS_ERROR_CODE: Readonly<Record<number, string>> = {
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
  500: "INTERNAL_ERROR",
  502: "INTERNAL_ERROR",
  503: "INTERNAL_ERROR",
  504: "TIMEOUT",
};

const MAX_TECHNICAL_DETAIL_CHARS = 800;

const REDACT_STOP_MARKER = "(?!\\s+(?:Bearer\\s+\\[REDACTED\\]|\\[REDACTED_TOKEN\\]|\\[PATH\\]|\\[STACK_FRAME\\]))";

const SENSITIVE_DETAIL_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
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

/**
 * Redacts credentials, headers, URL/JSON secrets, local absolute paths, stack frames,
 * and SQL/SQLite diagnostics from technical error strings before truncation.
 */
export function redactTechnicalDetail(raw: string, maxChars = MAX_TECHNICAL_DETAIL_CHARS): string {
  let sanitized = raw.trim();
  for (const [pattern, replacement] of SENSITIVE_DETAIL_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }
  return sanitized.length > maxChars
    ? `${sanitized.slice(0, maxChars)}…`
    : sanitized;
}

function extractTechnicalDetail(error: unknown, localizedDescription: string): string | undefined {
  let raw = "";
  if (typeof error === "string") {
    raw = error;
  } else if (error && typeof error === "object") {
    const record = error as { code?: unknown; status?: unknown; name?: unknown; message?: unknown };
    const parts: string[] = [];
    if (typeof record.status === "number") parts.push(`HTTP ${record.status}`);
    if (typeof record.code === "string" && record.code.trim()) parts.push(record.code.trim());
    if (typeof record.message === "string" && record.message.trim()) {
      parts.push(record.message.trim());
    } else if (typeof record.name === "string" && record.name.trim() && record.name !== "Error") {
      parts.push(record.name.trim());
    }
    raw = parts.join(" · ");
  }
  const redacted = redactTechnicalDetail(raw);
  if (!redacted || redacted === localizedDescription) return undefined;
  return redacted;
}

function isKnownErrorCode(code: string): code is keyof typeof ERROR_CODE_KEY_MAP {
  return Object.hasOwn(ERROR_CODE_KEY_MAP, code);
}

const STRING_ERROR_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/protocol_version_mismatch|protocol version mismatch|legacy_outbox_mutations|legacy_pending_blobs|legacy_uncommitted_drafts/i, "PROTOCOL_VERSION_MISMATCH"],
  [/sync[_\s-]*timeout|sync.*timed?\s*out/i, "SYNC_TIMEOUT"],
  [/signal timed out|request timed out|gateway timeout|\b504\b|timeout|timed out|etimedout|err_timed_out/i, "TIMEOUT"],
  [/quotaexceeded|quota exceeded|storage_quota_exceeded/i, "STORAGE_QUOTA_EXCEEDED"],
  [/opfs|access handle|locked by another tab|storage_locked|nomodificationallowed/i, "STORAGE_LOCKED"],
  [/wa-sqlite|wasm|locatefile/i, "WASM_INIT_FAILED"],
  [/payload_too_large|\b413\b|payload too large|entity too large|body too large/i, "PAYLOAD_TOO_LARGE"],
  [/token_revoked|token revoked/i, "TOKEN_REVOKED"],
  [/session_expired|session expired/i, "SESSION_EXPIRED"],
  [/\b401\b|unauthorized/i, "UNAUTHORIZED"],
  [/scope_denied|scope denied|insufficient scope|tagallowlist|spaceids/i, "SCOPE_DENIED"],
  [/\b403\b|forbidden|access denied|permission denied/i, "FORBIDDEN"],
  [/version_conflict|version conflict/i, "VERSION_CONFLICT"],
  [/\b409\b|\b412\b/i, "CONFLICT"],
  [/blob_not_found/i, "BLOB_NOT_FOUND"],
  [/\b404\b|not found/i, "NOT_FOUND"],
  [/\b400\b|\b422\b|validation_error/i, "VALIDATION_ERROR"],
  [/\b429\b|rate limit|too many requests|cooldown/i, "RATE_LIMITED"],
  [/\b500\b|\b502\b|\b503\b|internal server error|bad gateway|service unavailable/i, "INTERNAL_ERROR"],
  [/networkerror|failed to fetch|fetch failed|econnrefused|enotfound|enetunreach|err_network|err_internet_disconnected|offline|load failed/i, "NETWORK_ERROR"],
];

function classifyErrorMessage(rawMsg: string): string {
  const trimmed = rawMsg.trim();
  if (!trimmed) return "UNKNOWN";
  const upper = trimmed.toUpperCase();
  if (isKnownErrorCode(upper)) return upper;
  for (const [pattern, code] of STRING_ERROR_PATTERNS) {
    if (pattern.test(trimmed)) return code;
  }
  return "UNKNOWN";
}

function classifyErrorCode(error: unknown): string {
  if (typeof error === "string") {
    return classifyErrorMessage(error);
  }
  if (error && typeof error === "object") {
    const record = error as { code?: unknown; status?: unknown; name?: unknown; message?: unknown };
    if (typeof record.code === "string" && isKnownErrorCode(record.code)) {
      return record.code;
    }
    if (typeof record.status === "number") {
      const mappedByStatus = HTTP_STATUS_ERROR_CODE[record.status];
      if (mappedByStatus) return mappedByStatus;
      if (record.status >= 500) return "INTERNAL_ERROR";
    }
    const name = typeof record.name === "string" ? record.name : "";
    const rawMsg = typeof record.message === "string" ? record.message : "";
    if (name === "AbortError" || name === "TimeoutError") {
      return "TIMEOUT";
    }
    if (name === "QuotaExceededError") {
      return "STORAGE_QUOTA_EXCEEDED";
    }
    if (name === "NoModificationAllowedError") {
      return "STORAGE_LOCKED";
    }
    const byMsg = classifyErrorMessage(rawMsg);
    if (byMsg !== "UNKNOWN") {
      return byMsg;
    }
    if (error instanceof TypeError && /fetch|network|load/i.test(rawMsg)) {
      return "NETWORK_ERROR";
    }
  }
  return "UNKNOWN";
}

function isCoreUiErrorCode(code: string): code is keyof typeof UI_ERROR_CODE_METADATA {
  return Object.hasOwn(UI_ERROR_CODE_METADATA, code);
}

function resolveUiErrorCategory(code: string): UiErrorCategory | "unknown" {
  if (isCoreUiErrorCode(code)) {
    return UI_ERROR_CODE_METADATA[code].category;
  }
  if (Object.hasOwn(CLIENT_ERROR_CODE_CATEGORIES, code)) {
    return CLIENT_ERROR_CODE_CATEGORIES[code] ?? "unknown";
  }
  return "unknown";
}

function resolveAllowBlindRetry(code: string, unknownOutcome: boolean): boolean {
  if (unknownOutcome) return false;
  if (isCoreUiErrorCode(code)) {
    return UI_ERROR_CODE_METADATA[code].retryable;
  }
  return RETRYABLE_CLIENT_CODES.has(code);
}

/**
 * Zero-dependency counterpart to `@inkade/sdk`'s `isUnknownWriteOutcome`.
 * True when a mutating request may have committed server-side before failing
 * (timeout, abort, status 0/408/502/503/504/5xx, `INTERNAL_ERROR`, or network drop).
 */
export function isUnknownWriteOutcomeLike(error: unknown): boolean {
  if (error && typeof error === "object") {
    const record = error as { code?: unknown; status?: unknown; name?: unknown };
    if (
      record.status === 0 ||
      record.status === 408 ||
      record.status === 502 ||
      record.status === 503 ||
      record.status === 504 ||
      (typeof record.status === "number" && record.status >= 500)
    ) {
      return true;
    }
    if (typeof record.code === "string") {
      if (isCoreUiErrorCode(record.code)) {
        return UI_ERROR_CODE_METADATA[record.code].outcomeMayBeUnknown;
      }
      if (UNKNOWN_OUTCOME_CLIENT_CODES.has(record.code)) {
        return true;
      }
    }
    if (record.name === "AbortError" || record.name === "TimeoutError") {
      return true;
    }
  }
  return UNKNOWN_OUTCOME_CLIENT_CODES.has(classifyErrorCode(error));
}

/**
 * Resolves any thrown value into localized user-facing copy by structured `code`/`status`/`name`
 * or plain string error pattern, never exposing raw `error.message`, SQL diagnostics, or stack
 * strings in primary copy while keeping redacted diagnostics available for collapsible `<details>`.
 */
export function resolveUserFacingError(
  error: unknown,
  options?: Pick<PresentUserFacingErrorOptions, "title" | "fallbackDescription" | "isWriteOperation">,
): ResolvedUserFacingError {
  const code = classifyErrorCode(error);
  const category = resolveUiErrorCategory(code);
  const isUnknownWriteOutcome =
    options?.isWriteOperation === true && isUnknownWriteOutcomeLike(error);
  const allowBlindRetry = resolveAllowBlindRetry(code, isUnknownWriteOutcome);
  const mappedKey = isKnownErrorCode(code) ? ERROR_CODE_KEY_MAP[code] : undefined;
  let description: string;
  if (isUnknownWriteOutcome) {
    description = String(t("errors.unknownWriteOutcome"));
  } else if (mappedKey) {
    description = String(t(mappedKey));
  } else {
    description = options?.fallbackDescription ?? String(t("errors.unknown"));
  }
  const technicalDetail = extractTechnicalDetail(error, description);
  return {
    code,
    category,
    title: options?.title ?? String(t("errors.defaultTitle")),
    description,
    userMessage: description,
    ...(technicalDetail ? { technicalDetail } : {}),
    isUnknownWriteOutcome,
    allowBlindRetry,
  };
}

/**
 * Maps an error strictly via `@inkade/i18n` error keys and displays a consistent toast notification,
 * blocking raw `error.message` leakage across Web, Clipper, and Desktop surfaces.
 */
export function presentUserFacingError(
  error: unknown,
  options?: PresentUserFacingErrorOptions,
): ResolvedUserFacingError {
  const resolved = resolveUserFacingError(error, options);
  if (options?.notifier) {
    const emitTrusted = TRUSTED_ERROR_EMITTERS.get(options.notifier);
    if (emitTrusted) {
      emitTrusted(resolved.title, resolved.description);
    } else {
      options.notifier.error(resolved.title, resolved.description);
    }
  } else {
    const manager = options?.manager ?? toastManager;
    manager.add({
      title: resolved.title,
      ...(resolved.description ? { description: resolved.description } : {}),
      type: "error",
      timeout: 5000,
    });
  }
  return resolved;
}

export const inkadeNotifier: InkadeNotifier = createInkadeNotifier(toastManager);
