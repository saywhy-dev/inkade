import {
  assertNever,
  computeScopeHash,
  INKADE_ERROR_CODES,
  isHiddenResourceNotFoundError,
  isInkadeError,
  resolveSyncOpMetadata,
  SYNC_OP_NAMES,
  type InkadeErrorCode,
  type SyncMutationOp,
  type SyncPushErrorCode,
  type SyncPushMutationResult,
} from "@inkade/core";
import type { SyncClientIdAliasKey } from "@inkade/db";
import { MarkdownBoundedParseLimitError } from "@inkade/core/compute-lite";
import type { Principal } from "../../types.ts";
import { ComputeJobError, mapComputeJobError } from "../compute/compute-job-runner.ts";
import { resolvePrincipalActorKey } from "../scope-guard.ts";
import { SyncRejectedError } from "./sync-push-entity-types.ts";

export class GroupRollbackSignal extends Error {
  readonly failingIndex: number;
  readonly failedResult: SyncPushMutationResult;

  constructor(failingIndex: number, failedResult: SyncPushMutationResult) {
    super(failedResult.errorMessage ?? "Atomic sync push group failed");
    this.failingIndex = failingIndex;
    this.failedResult = failedResult;
  }
}

export function buildScopedIdempotencyClientKey(principal: Principal, clientId: string): string {
  const actorKey = resolvePrincipalActorKey(principal);
  const scopeHash = computeScopeHash(principal.scope);
  return `${clientId}::${actorKey}::${scopeHash}`;
}

export function buildClientAliasKey(principal: Principal, clientId: string): SyncClientIdAliasKey {
  return {
    principalKey: resolvePrincipalActorKey(principal),
    deviceClientId: clientId,
    scopeHash: computeScopeHash(principal.scope),
  };
}

/**
 * Returns the primary entity ID affected by a sync mutation result: for `daily.append`, the
 * created outline node (`op.nodeId`) rather than the container daily document (`op.entityId`);
 * for `prose.patch`, `op.documentId`; otherwise `op.entityId`.
 * Use `getSyncOpContainerEntityId` in sync-engine when the container document ID is needed.
 */
export function extractOpAffectedEntityId(op: SyncMutationOp): string {
  if (op.op === SYNC_OP_NAMES.byKey.DailyAppend) return op.nodeId;
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) return op.documentId;
  return op.entityId;
}

function mapInkadeErrorCode(code: InkadeErrorCode): SyncPushErrorCode {
  switch (code) {
    case INKADE_ERROR_CODES.byKey.NotFound:
    case INKADE_ERROR_CODES.byKey.Forbidden:
    case INKADE_ERROR_CODES.byKey.Unauthorized:
    case INKADE_ERROR_CODES.byKey.SessionExpired:
    case INKADE_ERROR_CODES.byKey.TokenRevoked:
    case INKADE_ERROR_CODES.byKey.ValidationError:
    case INKADE_ERROR_CODES.byKey.PayloadTooLarge:
    case INKADE_ERROR_CODES.byKey.Conflict:
    case INKADE_ERROR_CODES.byKey.VersionConflict:
    case INKADE_ERROR_CODES.byKey.InvalidParentCycle:
    case INKADE_ERROR_CODES.byKey.SectionNotFound:
    case INKADE_ERROR_CODES.byKey.HardDeleteBlocked:
    case INKADE_ERROR_CODES.byKey.RateLimited:
    case INKADE_ERROR_CODES.byKey.ProtocolVersionMismatch:
    case INKADE_ERROR_CODES.byKey.InternalError:
      return code;
    default:
      return assertNever(code, "InkadeErrorCode");
  }
}

function isSqlitePrimaryKeyCollision(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message;
  const code = (err as { code?: unknown }).code;
  return (
    code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
    (msg.includes("UNIQUE constraint failed:") && msg.includes(".id")) ||
    msg.includes("PRIMARY KEY constraint failed")
  );
}

export function mapMutationErrorToRejectedResult(
  mutationId: string,
  op: SyncMutationOp,
  err: unknown,
): SyncPushMutationResult {
  const base = {
    mutationId,
    status: "rejected" as const,
    entityType: resolveSyncOpMetadata(op).entityType,
    entityId: extractOpAffectedEntityId(op),
  };
  if (err instanceof SyncRejectedError) {
    return { ...base, errorCode: err.errorCode, errorMessage: err.message };
  }
  if (isHiddenResourceNotFoundError(err)) {
    return { ...base, errorCode: "NOT_FOUND", errorMessage: "Resource not found" };
  }
  if (isInkadeError(err)) {
    return { ...base, errorCode: mapInkadeErrorCode(err.code), errorMessage: err.message };
  }
  if (err instanceof ComputeJobError) {
    const mapped = mapComputeJobError(err);
    return { ...base, errorCode: mapped.syncErrorCode, errorMessage: err.message };
  }
  if (err instanceof MarkdownBoundedParseLimitError) {
    return { ...base, errorCode: "SERVICE_UNAVAILABLE", errorMessage: err.message };
  }
  if (isSqlitePrimaryKeyCollision(err)) {
    return {
      ...base,
      errorCode: "FORBIDDEN",
      errorMessage: "Entity ID belongs to another workspace or conflicts with existing ownership",
    };
  }
  if (err instanceof Error && err.name === "ZodError") {
    return { ...base, errorCode: "VALIDATION_ERROR", errorMessage: err.message };
  }
  return {
    ...base,
    errorCode: "INTERNAL_ERROR",
    errorMessage: "Internal server error",
  };
}
