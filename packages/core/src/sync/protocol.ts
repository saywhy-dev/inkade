import type { InkadeErrorCode } from "../errors.ts";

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
  "PROTOCOL_VERSION_MISMATCH",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
] as const;

export type SyncPushErrorCode = (typeof SYNC_PUSH_ERROR_CODES)[number];

// Compile-time proof that every InkadeErrorCode is represented in SyncPushErrorCode.
type MissingInkadeErrorCodes = Exclude<InkadeErrorCode, SyncPushErrorCode>;
const _assertAllInkadeErrorCodesCovered: MissingInkadeErrorCodes extends never ? true : never = true;
void _assertAllInkadeErrorCodesCovered;

/**
 * Sync push error codes representing permanent client/domain rejections that will not succeed on
 * blind retry (contrasted with transient failures like `RATE_LIMITED` or `INTERNAL_ERROR`).
 */
export const SYNC_PERMANENT_REJECTION_ERROR_CODES = new Set<SyncPushErrorCode>([
  "UNAUTHORIZED",
  "SESSION_EXPIRED",
  "TOKEN_REVOKED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION_ERROR",
  "CONFLICT",
  "VERSION_CONFLICT",
  "INVALID_PARENT_CYCLE",
  "SECTION_NOT_FOUND",
  "HARD_DELETE_BLOCKED",
  "BLOB_NOT_FOUND",
  "PROTOCOL_VERSION_MISMATCH",
  "PAYLOAD_TOO_LARGE",
]);

export function isPermanentSyncRejectionCode(code: string | undefined | null): boolean {
  return typeof code === "string" && SYNC_PERMANENT_REJECTION_ERROR_CODES.has(code as SyncPushErrorCode);
}
