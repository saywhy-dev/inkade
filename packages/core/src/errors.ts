export const INKADE_ERROR_CATEGORIES = [
  "retryable",
  "permanent",
  "protocol",
  "auth",
  "conflict",
  "not_found",
] as const;

export type InkadeErrorCategory = (typeof INKADE_ERROR_CATEGORIES)[number];

export interface InkadeErrorMetadata {
  readonly category: InkadeErrorCategory;
  readonly httpStatus: number;
  /** True only when a blind retry after backoff/cooldown may succeed without caller mutation. */
  readonly retryable: boolean;
  /** True when Sync V3 Push must classify rejection as permanent (non-retryable dead-letter). */
  readonly permanentSyncRejection: boolean;
  /** True when a mid-flight failure may have committed server-side (read back before retrying). */
  readonly outcomeMayBeUnknown: boolean;
}

export type InkadeErrorCode =
  | "UNAUTHORIZED"
  | "SESSION_EXPIRED"
  | "TOKEN_REVOKED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "CONFLICT"
  | "VERSION_CONFLICT"
  | "INVALID_PARENT_CYCLE"
  | "SECTION_NOT_FOUND"
  | "HARD_DELETE_BLOCKED"
  | "RATE_LIMITED"
  | "PROTOCOL_VERSION_MISMATCH"
  | "INTERNAL_ERROR";

/**
 * Single source of truth for HTTP status, failure category, retryability, Sync V3 permanence,
 * and unknown-write-outcome semantics across every Inkade runtime surface.
 */
export const ERROR_METADATA = {
  UNAUTHORIZED: {
    category: "auth",
    httpStatus: 401,
    retryable: false,
    permanentSyncRejection: true,
    outcomeMayBeUnknown: false,
  },
  SESSION_EXPIRED: {
    category: "auth",
    httpStatus: 401,
    retryable: false,
    permanentSyncRejection: true,
    outcomeMayBeUnknown: false,
  },
  TOKEN_REVOKED: {
    category: "auth",
    httpStatus: 401,
    retryable: false,
    permanentSyncRejection: true,
    outcomeMayBeUnknown: false,
  },
  FORBIDDEN: {
    category: "auth",
    httpStatus: 403,
    retryable: false,
    permanentSyncRejection: true,
    outcomeMayBeUnknown: false,
  },
  HARD_DELETE_BLOCKED: {
    category: "auth",
    httpStatus: 403,
    retryable: false,
    permanentSyncRejection: true,
    outcomeMayBeUnknown: false,
  },
  NOT_FOUND: {
    category: "not_found",
    httpStatus: 404,
    retryable: false,
    permanentSyncRejection: true,
    outcomeMayBeUnknown: false,
  },
  SECTION_NOT_FOUND: {
    category: "not_found",
    httpStatus: 404,
    retryable: false,
    permanentSyncRejection: true,
    outcomeMayBeUnknown: false,
  },
  VALIDATION_ERROR: {
    category: "permanent",
    httpStatus: 400,
    retryable: false,
    permanentSyncRejection: true,
    outcomeMayBeUnknown: false,
  },
  INVALID_PARENT_CYCLE: {
    category: "permanent",
    httpStatus: 422,
    retryable: false,
    permanentSyncRejection: true,
    outcomeMayBeUnknown: false,
  },
  CONFLICT: {
    category: "conflict",
    httpStatus: 409,
    retryable: false,
    permanentSyncRejection: true,
    outcomeMayBeUnknown: false,
  },
  VERSION_CONFLICT: {
    category: "conflict",
    httpStatus: 409,
    retryable: false,
    permanentSyncRejection: true,
    outcomeMayBeUnknown: false,
  },
  RATE_LIMITED: {
    category: "retryable",
    httpStatus: 429,
    retryable: true,
    permanentSyncRejection: false,
    outcomeMayBeUnknown: false,
  },
  PROTOCOL_VERSION_MISMATCH: {
    category: "protocol",
    httpStatus: 400,
    retryable: false,
    permanentSyncRejection: true,
    outcomeMayBeUnknown: false,
  },
  INTERNAL_ERROR: {
    category: "retryable",
    httpStatus: 500,
    retryable: true,
    permanentSyncRejection: false,
    outcomeMayBeUnknown: true,
  },
} as const satisfies Readonly<Record<InkadeErrorCode, InkadeErrorMetadata>>;

export const ERROR_HTTP_STATUS: Readonly<Record<InkadeErrorCode, number>> = Object.freeze(
  Object.fromEntries(
    (Object.keys(ERROR_METADATA) as InkadeErrorCode[]).map((code) => [
      code,
      ERROR_METADATA[code].httpStatus,
    ]),
  ) as Record<InkadeErrorCode, number>,
);

export function getInkadeErrorMetadata(code: InkadeErrorCode): InkadeErrorMetadata {
  return ERROR_METADATA[code];
}

export function getErrorCategory(code: InkadeErrorCode): InkadeErrorCategory {
  return ERROR_METADATA[code].category;
}

export function isRetryableErrorCode(code: InkadeErrorCode): boolean {
  return ERROR_METADATA[code].retryable;
}

export function isPermanentRejectionErrorCode(code: InkadeErrorCode): boolean {
  return ERROR_METADATA[code].permanentSyncRejection;
}

/**
 * Single-point HTTP status fallback for framework exceptions (`HTTPException`) and transport
 * wrappers. Unregistered 4xx statuses collapse to `VALIDATION_ERROR`; all other statuses collapse
 * to `INTERNAL_ERROR`.
 */
export function resolveInkadeErrorCodeFromHttpStatus(status: number): InkadeErrorCode {
  switch (status) {
    case 400:
      return "VALIDATION_ERROR";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 409:
      return "CONFLICT";
    case 429:
      return "RATE_LIMITED";
    default:
      if (status >= 400 && status < 500) {
        return "VALIDATION_ERROR";
      }
      return "INTERNAL_ERROR";
  }
}

export class InkadeError extends Error {
  readonly code: InkadeErrorCode;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown> | undefined;

  constructor(
    code: InkadeErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "InkadeError";
    this.code = code;
    this.httpStatus = ERROR_METADATA[code].httpStatus;
    this.details = details;
  }
}

export function isInkadeError(error: unknown): error is InkadeError {
  return error instanceof InkadeError;
}

/**
 * Single-point existence-oracle predicate: scope denials that mark a concrete non-space resource
 * as hidden must be projected identically to `404 NOT_FOUND` without details on REST, MCP, and
 * Sync V3.
 */
export function isHiddenResourceNotFoundError(err: unknown): boolean {
  return (
    isInkadeError(err) &&
    err.code === "FORBIDDEN" &&
    err.details?.hiddenResource === true &&
    err.details?.hiddenResourceType !== "space"
  );
}

export type ExpectedErrorReasonCode =
  | "storage_unavailable"
  | "storage_quota"
  | "abort_cancelled"
  | "not_found"
  | "parse_invalid"
  | "unsupported_platform"
  | "stream_closed"
  | "network_offline"
  | "cleanup_best_effort"
  | "optimistic_secondary";

/**
 * Explicitly acknowledges an expected, non-fatal error at a catch boundary using a
 * closed reason code instead of a free-text fallback comment.
 */
export function ignoreExpectedError(
  _err: unknown,
  _reasonCode: ExpectedErrorReasonCode,
): void {
  // Intentional no-op; the structured reasonCode documents the catch contract.
}
