import {
  ERROR_METADATA,
  type InkadeErrorCategory,
  type InkadeErrorCode,
  INKADE_ERROR_CATEGORIES,
} from "../errors.ts";
import {
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
} from "../types/sync.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const SYNC_REBOOTSTRAP_REASONS = /*#__PURE__*/ defineLiteralSet([
  "epoch_mismatch",
  "seq_ahead_of_server",
  "seq_pruned",
  "manifest_mismatch",
]);

export type SyncRebootstrapReason = (typeof SYNC_REBOOTSTRAP_REASONS.values)[number];

/**
 * Explicit wire error code shared by sync push/pull rejection responses and client transport
 * handling when the client and server protocol version ranges do not overlap.
 */
export const PROTOCOL_VERSION_MISMATCH = "PROTOCOL_VERSION_MISMATCH" as const;
export type ProtocolVersionMismatchCode = typeof PROTOCOL_VERSION_MISMATCH;

/**
 * Exhaustive set of wire error codes emitted by `POST /api/v1/sync/push` mutation results.
 * Every domain `InkadeErrorCode` plus sync-transport codes maps 1:1 without lossy collapse.
 */
export const SYNC_PUSH_ERROR_CODES = /*#__PURE__*/ defineLiteralSet([
  "NOT_FOUND",
  "FORBIDDEN",
  "UNAUTHORIZED",
  "SESSION_EXPIRED",
  "TOKEN_REVOKED",
  "VALIDATION_ERROR",
  "CONFLICT",
  "VERSION_CONFLICT",
  "INVALID_PARENT_CYCLE",
  "SECTION_NOT_FOUND",
  "HARD_DELETE_BLOCKED",
  "BLOB_NOT_FOUND",
  "GROUP_ABORTED",
  "PROTOCOL_VERSION_MISMATCH",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
]);

export type SyncPushErrorCode = (typeof SYNC_PUSH_ERROR_CODES.values)[number];

// Compile-time proof that every InkadeErrorCode is represented in SyncPushErrorCode.
type MissingInkadeErrorCodes = Exclude<InkadeErrorCode, SyncPushErrorCode>;
const _assertAllInkadeErrorCodesCovered: MissingInkadeErrorCodes extends never ? true : never = true;
void _assertAllInkadeErrorCodesCovered;

export interface SyncPushErrorMetadata {
  readonly category: InkadeErrorCategory;
  readonly retryable: boolean;
  readonly permanentSyncRejection: boolean;
}

/**
 * Metadata for sync-transport error codes that do not exist in domain `InkadeErrorCode`.
 */
export const SYNC_ONLY_ERROR_METADATA = {
  BLOB_NOT_FOUND: {
    category: INKADE_ERROR_CATEGORIES.byKey.NotFound,
    retryable: false,
    permanentSyncRejection: true,
  },
  PAYLOAD_TOO_LARGE: {
    category: INKADE_ERROR_CATEGORIES.byKey.Permanent,
    retryable: false,
    permanentSyncRejection: true,
  },
  // Sibling abort inside an atomic group may succeed once isolated or retried.
  GROUP_ABORTED: {
    category: INKADE_ERROR_CATEGORIES.byKey.Retryable,
    retryable: true,
    permanentSyncRejection: false,
  },
} as const satisfies Record<Exclude<SyncPushErrorCode, InkadeErrorCode>, SyncPushErrorMetadata>;

/**
 * Unified Sync V4 error metadata table derived from `ERROR_METADATA` plus sync-only codes.
 */
export const SYNC_PUSH_ERROR_METADATA = {
  ...ERROR_METADATA,
  ...SYNC_ONLY_ERROR_METADATA,
} as const satisfies Readonly<Record<SyncPushErrorCode, SyncPushErrorMetadata>>;

/**
 * Sync push error codes representing permanent client/domain rejections that will not succeed on
 * blind retry (contrasted with transient failures like `RATE_LIMITED`, `INTERNAL_ERROR`, or `GROUP_ABORTED`).
 */
export const SYNC_PERMANENT_REJECTION_ERROR_CODES = new Set<SyncPushErrorCode>(
  (Object.entries(SYNC_PUSH_ERROR_METADATA) as [SyncPushErrorCode, SyncPushErrorMetadata][])
    .filter(([, meta]) => meta.permanentSyncRejection)
    .map(([code]) => code),
);

export function isPermanentSyncRejectionCode(code: string | undefined | null): boolean {
  return typeof code === "string" && SYNC_PERMANENT_REJECTION_ERROR_CODES.has(code as SyncPushErrorCode);
}

export type SyncProtocolVersionCheckResult =
  | { readonly ok: true; readonly version: number }
  | { readonly ok: false; readonly min: number; readonly max: number };

export type SyncProtocolRangeResolution =
  | { readonly kind: "ok"; readonly version: number }
  | { readonly kind: "mismatch"; readonly min?: number; readonly max?: number }
  | { readonly kind: "invalid" };

/**
 * Pure protocol version gate shared by sync push/checksums pre-validation and service entrypoints.
 */
export function checkSyncProtocolVersion(version: number): SyncProtocolVersionCheckResult {
  if (
    Number.isInteger(version) &&
    version >= SYNC_MIN_PROTOCOL_VERSION &&
    version <= SYNC_MAX_PROTOCOL_VERSION
  ) {
    return { ok: true, version };
  }
  return {
    ok: false,
    min: SYNC_MIN_PROTOCOL_VERSION,
    max: SYNC_MAX_PROTOCOL_VERSION,
  };
}

/**
 * Resolves a possibly partial pull version range `[minVersion, maxVersion]` against the server's
 * supported window. Single-sided out-of-range bounds (e.g. `{ maxProtocolVersion: 3 }` or
 * `{ minProtocolVersion: 5 }`) resolve as `"mismatch"` rather than falling back to defaults and
 * collapsing into an invalid `min > max` validation error.
 */
export function resolveSyncProtocolRange(
  minVersion: number | undefined,
  maxVersion: number | undefined,
): SyncProtocolRangeResolution {
  if (minVersion !== undefined && (!Number.isInteger(minVersion) || minVersion < 1)) {
    return { kind: "invalid" };
  }
  if (maxVersion !== undefined && (!Number.isInteger(maxVersion) || maxVersion < 1)) {
    return { kind: "invalid" };
  }
  if (minVersion !== undefined && maxVersion !== undefined) {
    if (minVersion > maxVersion) {
      return { kind: "invalid" };
    }
    const negotiated = negotiateSyncProtocolVersion(minVersion, maxVersion);
    return negotiated === null
      ? { kind: "mismatch", min: minVersion, max: maxVersion }
      : { kind: "ok", version: negotiated };
  }
  if (minVersion === undefined && maxVersion !== undefined) {
    if (maxVersion < SYNC_MIN_PROTOCOL_VERSION) {
      return { kind: "mismatch", max: maxVersion };
    }
    return { kind: "ok", version: Math.min(maxVersion, SYNC_MAX_PROTOCOL_VERSION) };
  }
  if (minVersion !== undefined && maxVersion === undefined) {
    if (minVersion > SYNC_MAX_PROTOCOL_VERSION) {
      return { kind: "mismatch", min: minVersion };
    }
    return { kind: "ok", version: SYNC_MAX_PROTOCOL_VERSION };
  }
  return { kind: "ok", version: SYNC_MAX_PROTOCOL_VERSION };
}

/**
 * Negotiates the highest mutually supported sync protocol version in `[minVersion, maxVersion]`,
 * strictly hard-rejecting V1/V2/V3-only clients when `SYNC_MIN_PROTOCOL_VERSION === 4`.
 */
export function negotiateSyncProtocolVersion(
  minVersion: number,
  maxVersion: number,
): number | null {
  if (!Number.isInteger(minVersion) || !Number.isInteger(maxVersion) || minVersion > maxVersion) {
    return null;
  }
  const overlapMin = Math.max(minVersion, SYNC_MIN_PROTOCOL_VERSION);
  const overlapMax = Math.min(maxVersion, SYNC_MAX_PROTOCOL_VERSION);
  return overlapMin <= overlapMax ? overlapMax : null;
}
