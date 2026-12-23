import type { WorkspaceId } from "@inkade/core";
import { LOCAL_SYNC_STORAGE_VERSION, sha256Hex } from "@inkade/core/pure";
import type {
  LocalOutboxStore,
  SyncNamespaceInput,
  SyncNamespaceMeta,
} from "../types/index.ts";

export interface LiveNamespaceIdentity {
  readonly serverOrigin: string;
  readonly serverInstanceId?: string | null | undefined;
  readonly workspaceId: WorkspaceId;
  readonly principalId: string;
}

export type DomainMigrationResult =
  | { readonly migrated: false }
  | {
      readonly migrated: true;
      readonly previousOrigin: string;
      readonly nextOrigin: string;
    };

export interface AccountSwitchGuardResult {
  readonly blocked: boolean;
  readonly pendingCount: number;
  readonly conflictCount: number;
  readonly deadLetterCount: number;
  readonly pendingBlobCount: number;
  readonly mergeReviewCount: number;
}

/**
 * Derives a deterministic 24-hex-char namespace identifier isolating local stores
 * by schema version, server instance (or origin fallback), workspace, and principal.
 */
export function computeSyncNamespace(input: SyncNamespaceInput): string {
  const identity =
    input.serverInstanceId !== undefined &&
    input.serverInstanceId !== null &&
    input.serverInstanceId.length > 0
      ? input.serverInstanceId
      : input.serverOrigin;
  const storageVersion = input.storageVersion ?? LOCAL_SYNC_STORAGE_VERSION;
  return sha256Hex(
    `${storageVersion}|${identity}|${input.workspaceId}|${input.principalId}`,
  ).slice(0, 24);
}

/**
 * Detects when the server origin changed (e.g., tunnel/domain migration) while
 * `serverInstanceId`, `workspaceId`, and `principalId` still identify the same instance.
 */
export function detectDomainMigration(
  stored: SyncNamespaceMeta,
  live: LiveNamespaceIdentity,
): DomainMigrationResult {
  const sameInstance =
    Boolean(stored.serverInstanceId) &&
    Boolean(live.serverInstanceId) &&
    stored.serverInstanceId === live.serverInstanceId;
  if (
    sameInstance &&
    stored.workspaceId === live.workspaceId &&
    stored.principalId === live.principalId &&
    stored.serverOrigin !== live.serverOrigin
  ) {
    return {
      migrated: true,
      previousOrigin: stored.serverOrigin,
      nextOrigin: live.serverOrigin,
    };
  }
  return { migrated: false };
}

/**
 * Checks whether switching accounts/instances must be guarded due to unsynced local work.
 *
 * Every bucket that a sign-out purge would destroy is counted: queued/in-flight/blocked
 * mutations, unresolved conflicts, dead letters, un-uploaded attachment drafts, and unresolved
 * auto-merge reviews (each still holds both document bodies). Dismissed merge reviews are not risk.
 */
export async function checkAccountSwitchGuard(
  outbox: LocalOutboxStore,
): Promise<AccountSwitchGuardResult> {
  const [mutations, deadLetters, blobSummaries, mergeReviews] = await Promise.all([
    outbox.listMutations(),
    outbox.listDeadLetters(),
    outbox.listPendingBlobSummaries(),
    outbox.listMergeReviewSummaries(),
  ]);
  let pendingCount = 0;
  let conflictCount = 0;
  for (const mutation of mutations) {
    if (mutation.status === "conflict") conflictCount += 1;
    else pendingCount += 1;
  }
  const deadLetterCount = deadLetters.length;
  const pendingBlobCount = blobSummaries.filter(
    (blob) => blob.status === "pending_upload" || blob.status === "uploading",
  ).length;
  const mergeReviewCount = mergeReviews.filter((review) => !review.dismissed).length;
  return {
    blocked:
      pendingCount > 0 ||
      conflictCount > 0 ||
      deadLetterCount > 0 ||
      pendingBlobCount > 0 ||
      mergeReviewCount > 0,
    pendingCount,
    conflictCount,
    deadLetterCount,
    pendingBlobCount,
    mergeReviewCount,
  };
}
