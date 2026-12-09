import { ID_PREFIXES, asWorkspaceId, createClientDeterministicId } from "@inkade/core";
import type { WorkspaceId } from "@inkade/core";
import type {
  MigrateLocalToRemoteInput,
  MigrationCheckpoint,
  MigrationClientLike,
  MigrationContext,
  MigrationProgressEvent,
  MigrationRemapPlan,
  MutableMigrationState,
  PulledWorkspaceBundle,
  SyncMutationEnvelope,
  SyncMutationOp,
} from "./types.ts";

export function createSnapshotCheckpoint(state: MutableMigrationState): MigrationCheckpoint {
  return {
    mode: state.mode,
    clientId: state.clientId,
    targetWorkspaceId: state.targetWorkspaceId,
    idMapEntries: Array.from(state.idMap.entries()),
    redirectedDocumentEntries: Array.from(state.redirectedDocuments.entries()),
    completedBlobSha256s: Array.from(state.completedBlobSha256s),
    completedMutationIds: Array.from(state.completedMutationIds),
    completedAttachmentIds: Array.from(state.completedAttachmentIds),
    skippedAttachmentIds: Array.from(state.skippedAttachmentIds),
    nextClientSeq: state.nextClientSeq,
  };
}

export function asMutableState(input: MigrateLocalToRemoteInput): MutableMigrationState {
  const cp = input.checkpoint;
  return {
    mode: input.mode,
    clientId:
      cp?.clientId ?? input.clientId ?? `mig_${createClientDeterministicId(ID_PREFIXES.sandbox).slice(4)}`,
    targetWorkspaceId: input.targetWorkspaceId ?? cp?.targetWorkspaceId ?? null,
    idMap: new Map(cp?.idMapEntries ?? []),
    redirectedDocuments: new Map(cp?.redirectedDocumentEntries ?? []),
    completedBlobSha256s: new Set(cp?.completedBlobSha256s ?? []),
    completedMutationIds: new Set(cp?.completedMutationIds ?? []),
    completedAttachmentIds: new Set(cp?.completedAttachmentIds ?? []),
    skippedAttachmentIds: new Set(cp?.skippedAttachmentIds ?? []),
    nextClientSeq: cp?.nextClientSeq ?? 1,
  };
}

export function emitProgress(
  onProgress: MigrateLocalToRemoteInput["onProgress"],
  event: MigrationProgressEvent,
): void {
  onProgress?.(event);
}

export function makeEnvelope(
  state: MutableMigrationState,
  mutationId: string,
  partitionKey: string,
  nowIso: string,
  op: SyncMutationOp,
): SyncMutationEnvelope {
  const clientSeq = state.nextClientSeq;
  state.nextClientSeq += 1;
  return {
    mutationId,
    clientId: state.clientId,
    clientSeq,
    partitionKey,
    createdAt: nowIso,
    op,
  };
}

export async function resolveTargetWorkspaceId(
  input: MigrateLocalToRemoteInput,
  localBundle: PulledWorkspaceBundle,
  remoteBundle: PulledWorkspaceBundle,
  state: MutableMigrationState,
): Promise<WorkspaceId> {
  if (state.targetWorkspaceId) {
    return state.targetWorkspaceId;
  }
  if (remoteBundle.workspace?.id) {
    state.targetWorkspaceId = remoteBundle.workspace.id;
    return remoteBundle.workspace.id;
  }
  if (input.remoteClient.auth) {
    const whoami = await input.remoteClient.auth.whoami();
    state.targetWorkspaceId = whoami.workspaceId;
    return whoami.workspaceId;
  }
  const fallback = localBundle.workspace?.id ?? asWorkspaceId("ws_migrated");
  state.targetWorkspaceId = fallback;
  return fallback;
}

export async function resolveRemotePrincipalKey(
  client: MigrationClientLike,
  fallbackKey: string,
): Promise<string> {
  if (!client.auth) return fallbackKey;
  const whoami = await client.auth.whoami();
  if (whoami.principalKind === "user" && whoami.userId) {
    return `user:${whoami.userId}`;
  }
  if (whoami.tokenId) {
    return `token:${whoami.tokenId}`;
  }
  return fallbackKey;
}

/** Builds the shared context passed to every migration stage. */
export function createMigrationContext(
  input: MigrateLocalToRemoteInput,
  state: MutableMigrationState,
  localBundle: PulledWorkspaceBundle,
  remoteBundle: PulledWorkspaceBundle,
  targetWorkspaceId: WorkspaceId,
  nowIso: string,
  warnings: string[],
  isResuming: boolean,
  remapPlan: MigrationRemapPlan,
): MigrationContext {
  return {
    input,
    state,
    localBundle,
    remoteBundle,
    targetWorkspaceId,
    nowIso,
    warnings,
    isResuming,
    remapPlan,
  };
}
