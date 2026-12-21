import {
  asWorkspaceId,
  AUDIT_PRINCIPAL_KINDS,
  createClientDeterministicId,
  ID_PREFIXES,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_MAX_PROTOCOL_VERSION,
  type OpenEntityType,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type WorkspaceId,
} from "@inkade/core";
import type {
  AssignedTaskFieldsEntry,
  MigrateLocalToRemoteInput,
  MigrationCheckpoint,
  MigrationClientLike,
  MigrationContext,
  MigrationPhaseProgressEntry,
  MigrationProgressEvent,
  MigrationRemapPlan,
  MutableMigrationState,
  PulledWorkspaceBundle,
} from "./types.ts";
import { buildWrittenRanges } from "./checkpoint.ts";

export function createSnapshotCheckpoint(state: MutableMigrationState): MigrationCheckpoint {
  const assignedTaskFields: Record<string, AssignedTaskFieldsEntry> = {};
  for (const [taskId, entry] of state.assignedTaskFields.entries()) {
    assignedTaskFields[taskId] = entry;
  }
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
    ...(Object.keys(assignedTaskFields).length > 0 ? { assignedTaskFields } : {}),
    phaseProgress: [...state.phaseProgress],
    writtenRanges: buildWrittenRanges(state.writtenEntityIdsByType),
    ...(state.blankTargetVerified ? { blankTargetVerified: true } : {}),
    storageVersion: state.storageVersion,
    protocolVersion: state.protocolVersion,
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
    assignedTaskFields: new Map(Object.entries(cp?.assignedTaskFields ?? {})),
    mappedExistingIdsByType: new Map(),
    expectedRemoteIdsByType: new Map(),
    pushedCountByType: new Map(),
    writtenEntityIdsByType: new Map(
      (cp?.writtenRanges ?? []).map((range) => [range.entityType, new Set(range.ids)]),
    ),
    phaseProgress: [...(cp?.phaseProgress ?? [])],
    nextClientSeq: cp?.nextClientSeq ?? 1,
    blankTargetVerified: cp?.blankTargetVerified === true,
    workspaceSchemaVersion: null,
    storageVersion: cp?.storageVersion ?? LOCAL_SYNC_STORAGE_VERSION,
    protocolVersion: cp?.protocolVersion ?? SYNC_MAX_PROTOCOL_VERSION,
  };
}

export function recordPhaseProgress(
  state: MutableMigrationState,
  event: MigrationProgressEvent,
  completedAt: string,
): void {
  const entry: MigrationPhaseProgressEntry = {
    phase: event.phase,
    ...(event.currentItem ? { label: event.currentItem } : {}),
    done: event.done,
    total: event.total,
    completedAt,
  };
  state.phaseProgress.push(entry);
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

export function recordMappedExistingEntity(
  state: MutableMigrationState,
  entityType: OpenEntityType,
  remoteEntityId: string,
): void {
  let mapped = state.mappedExistingIdsByType.get(entityType);
  if (!mapped) {
    mapped = new Set<string>();
    state.mappedExistingIdsByType.set(entityType, mapped);
  }
  mapped.add(remoteEntityId);

  let expected = state.expectedRemoteIdsByType.get(entityType);
  if (!expected) {
    expected = new Set<string>();
    state.expectedRemoteIdsByType.set(entityType, expected);
  }
  expected.add(remoteEntityId);
}

export function recordExpectedTargetEntity(
  state: MutableMigrationState,
  entityType: OpenEntityType,
  remoteEntityId: string,
): void {
  let expected = state.expectedRemoteIdsByType.get(entityType);
  if (!expected) {
    expected = new Set<string>();
    state.expectedRemoteIdsByType.set(entityType, expected);
  }
  expected.add(remoteEntityId);
}

export function replaceExpectedTargetEntity(
  state: MutableMigrationState,
  entityType: OpenEntityType,
  previousId: string,
  canonicalId: string,
): void {
  const expected = state.expectedRemoteIdsByType.get(entityType);
  if (expected) {
    expected.delete(previousId);
    expected.add(canonicalId);
    return;
  }
  recordExpectedTargetEntity(state, entityType, canonicalId);
}

export function incrementPushedEntityCount(
  state: MutableMigrationState,
  entityType: OpenEntityType,
  delta = 1,
): void {
  state.pushedCountByType.set(entityType, (state.pushedCountByType.get(entityType) ?? 0) + delta);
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
  if (whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User && whoami.userId) {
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
