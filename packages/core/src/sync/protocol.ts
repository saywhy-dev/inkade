import {
  ERROR_METADATA,
  type InkadeErrorCategory,
  type InkadeErrorCode,
} from "../errors.ts";
import {
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
} from "../types/sync.ts";

export const SYNC_REBOOTSTRAP_REASONS = [
  "epoch_mismatch",
  "seq_ahead_of_server",
  "seq_pruned",
  "manifest_mismatch",
] as const;

export type SyncRebootstrapReason = (typeof SYNC_REBOOTSTRAP_REASONS)[number];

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
export const SYNC_PUSH_ERROR_CODES = [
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
  PROTOCOL_VERSION_MISMATCH,
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
] as const;

export type SyncPushErrorCode = (typeof SYNC_PUSH_ERROR_CODES)[number];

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
    category: "not_found",
    retryable: false,
    permanentSyncRejection: true,
  },
  PAYLOAD_TOO_LARGE: {
    category: "permanent",
    retryable: false,
    permanentSyncRejection: true,
  },
  // Sibling abort inside an atomic group may succeed once isolated or retried.
  GROUP_ABORTED: {
    category: "retryable",
    retryable: true,
    permanentSyncRejection: false,
  },
} as const satisfies Record<Exclude<SyncPushErrorCode, InkadeErrorCode>, SyncPushErrorMetadata>;

/**
 * Unified Sync V3 error metadata table derived from `ERROR_METADATA` plus sync-only codes.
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

/**
 * Negotiates the highest mutually supported sync protocol version in `[minVersion, maxVersion]`,
 * strictly hard-rejecting V1/V2-only clients when `SYNC_MIN_PROTOCOL_VERSION === 3`.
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
