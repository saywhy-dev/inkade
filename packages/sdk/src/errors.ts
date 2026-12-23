import {
  ERROR_METADATA,
  resolveInkadeErrorCodeFromHttpStatus,
  INKADE_ERROR_CATEGORIES,
} from "@inkade/core/pure";
import type { InkadeErrorCategory, InkadeErrorCode } from "@inkade/core";

export class InkadeApiError extends Error {
  readonly status: number;
  readonly code: InkadeErrorCode | (string & {});
  readonly details?: Record<string, unknown> | undefined;

  constructor(
    status: number,
    code: InkadeErrorCode | (string & {}),
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "InkadeApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class InkadeTimeoutError extends Error {
  readonly outcomeMayBeUnknown?: boolean | undefined;

  constructor(message: string, options?: { readonly outcomeMayBeUnknown?: boolean | undefined }) {
    super(message);
    this.name = "TimeoutError";
    if (options?.outcomeMayBeUnknown !== undefined) {
      this.outcomeMayBeUnknown = options.outcomeMayBeUnknown;
    }
  }
}

export function createTimeoutError(
  message: string,
  options?: { readonly outcomeMayBeUnknown?: boolean | undefined },
): InkadeTimeoutError {
  return new InkadeTimeoutError(message, options);
}

export function createAbortError(message = "The operation was aborted."): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

export function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function isInkadeApiError(error: unknown): error is InkadeApiError {
  return error instanceof InkadeApiError;
}

const EXTRA_CODE_CATEGORIES: Readonly<Record<string, InkadeErrorCategory>> = {
  SIGNUP_DISABLED: INKADE_ERROR_CATEGORIES.byKey.Auth,
  MISDIRECTED_REQUEST: INKADE_ERROR_CATEGORIES.byKey.Permanent,
  PAYLOAD_TOO_LARGE: INKADE_ERROR_CATEGORIES.byKey.Permanent,
  BLOB_NOT_FOUND: INKADE_ERROR_CATEGORIES.byKey.NotFound,
  GROUP_ABORTED: INKADE_ERROR_CATEGORIES.byKey.Retryable,
  DEPENDENCY_DEAD_LETTERED: INKADE_ERROR_CATEGORIES.byKey.Permanent,
};

/**
 * Classifies an API/transport error into the canonical 6-value `InkadeErrorCategory` derived
 * from `@inkade/core`'s `ERROR_METADATA`, returning `"unknown"` when no contract signal exists.
 */
export function getApiErrorCategory(error: unknown): InkadeErrorCategory | "unknown" {
  if (isInkadeApiError(error)) {
    if (Object.hasOwn(ERROR_METADATA, error.code)) {
      return ERROR_METADATA[error.code as InkadeErrorCode].category;
    }
    const extraCategory = Object.hasOwn(EXTRA_CODE_CATEGORIES, error.code)
      ? EXTRA_CODE_CATEGORIES[error.code]
      : undefined;
    if (extraCategory !== undefined) {
      return extraCategory;
    }
    if (error.status === 0) {
      return "retryable";
    }
    if (error.status >= 400) {
      return ERROR_METADATA[resolveInkadeErrorCodeFromHttpStatus(error.status)].category;
    }
    return "unknown";
  }
  if (isLikelyNetworkError(error)) {
    return "retryable";
  }
  return "unknown";
}

/**
 * True when a mutating request may have committed server-side before failing (transport drop,
 * timeout, abort, gateway 502/503/504, or `INTERNAL_ERROR`). Callers must read back state or
 * reconcile by idempotency key rather than blindly retrying or declaring success.
 */
export function isUnknownWriteOutcome(error: unknown): boolean {
  if (isInkadeApiError(error)) {
    if (
      error.status === 0 ||
      error.status === 408 ||
      error.status === 502 ||
      error.status === 503 ||
      error.status === 504
    ) {
      return true;
    }
    if (Object.hasOwn(ERROR_METADATA, error.code)) {
      return ERROR_METADATA[error.code as InkadeErrorCode].outcomeMayBeUnknown;
    }
    return error.status >= 500;
  }
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return true;
  }
  return isLikelyNetworkError(error);
}

/**
 * Classifies connectivity/transport failures (browser offline, TypeError, gateway errors >= 502,
 * or connection-level error messages) for consistent offline retry decisions across Web/Mobile/Clipper.
 */
export function isLikelyNetworkError(error: unknown): boolean {
  const nav = (globalThis as { readonly navigator?: { readonly onLine?: boolean } }).navigator;
  if (nav?.onLine === false) return true;
  if (isInkadeApiError(error)) {
    return error.status === 0 || error.status >= 502;
  }
  if (error instanceof TypeError) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /failed to fetch|networkerror|network request failed|fetch failed|econnrefused|enotfound|etimedout|timeout|offline/i.test(
    message,
  );
}

/**
 * Classifies HTTP status codes for **offline queue retention** (`0`, `401`, `408`, `429`, `>= 500`).
 *
 * NOTE: `401` is intentionally retained here so queued user drafts/mutations survive until the
 * user re-authenticates; it must NOT be treated as an unconditional background auto-retry signal
 * (for Sync V3 Push, `ERROR_METADATA.UNAUTHORIZED.permanentSyncRejection` is `true`).
 */
export function isRetryableOfflineStatus(status: number): boolean {
  return status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;
}
