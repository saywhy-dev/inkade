import { sha256Hex, SYNC_SCHEMA_VERSION, type WorkspaceId } from "@inkade/core";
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
  readonly deadLetterCount: number;
  readonly pendingBlobCount: number;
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
  return sha256Hex(
    `${SYNC_SCHEMA_VERSION}|${identity}|${input.workspaceId}|${input.principalId}`,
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
 */
export async function checkAccountSwitchGuard(
  outbox: LocalOutboxStore,
): Promise<AccountSwitchGuardResult> {
  const [mutations, deadLetters, blobs] = await Promise.all([
    outbox.listMutations(),
    outbox.listDeadLetters(),
    outbox.listPendingBlobs(),
  ]);
  const pendingCount = mutations.length;
  const deadLetterCount = deadLetters.length;
  const pendingBlobCount = blobs.filter(
    (blob) => blob.status === "pending_upload" || blob.status === "uploading",
  ).length;
  return {
    blocked: pendingCount > 0 || deadLetterCount > 0 || pendingBlobCount > 0,
    pendingCount,
    deadLetterCount,
    pendingBlobCount,
  };
}
