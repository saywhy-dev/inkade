import type { OpenEntityType } from "@inkade/core";
import {
  advanceCheckpointPhase,
  createInitialCheckpoint,
  validateMigrationCheckpoint,
  type MigrationCheckpoint as CoreMigrationCheckpoint,
  type MigrationCheckpointStore as CoreMigrationCheckpointStore,
  type MigrationPhase,
} from "@inkade/migration-core";
import type {
  MigrationCheckpoint,
  MigrationCheckpointStore,
  MigrationProgressPhase,
  MigrationWrittenRange,
  MutableMigrationState,
} from "./types.ts";

const DESKTOP_TO_CORE_PHASE: Readonly<Record<MigrationProgressPhase, MigrationPhase>> = {
  pulling_local: "preflight",
  inspecting_remote: "preflight",
  remapping: "topology",
  uploading_blobs: "uploading_blobs",
  migrating_attachments: "uploading_attachments",
  pushing_entities: "pushing_entities",
  complete: "complete",
};

export const CORE_TO_DESKTOP_PHASE: Readonly<Record<MigrationPhase, MigrationProgressPhase>> = {
  preflight: "inspecting_remote",
  topology: "remapping",
  uploading_blobs: "uploading_blobs",
  uploading_attachments: "migrating_attachments",
  pushing_entities: "pushing_entities",
  reconciling: "pushing_entities",
  complete: "complete",
};

/** Stable key for a durable checkpoint when the caller does not supply an explicit run id. */
export function resolveCheckpointKey(input: {
  readonly checkpointKey?: string | undefined;
  readonly clientId?: string | undefined;
  readonly checkpoint?: Partial<MigrationCheckpoint> | undefined;
}): string {
  return input.checkpointKey ?? input.clientId ?? input.checkpoint?.clientId ?? "default";
}

/** Converts the exact set of applied entity ids into a compact, persistable range report. */
export function buildWrittenRanges(
  byType: ReadonlyMap<OpenEntityType, ReadonlySet<string>>,
): MigrationWrittenRange[] {
  const ranges: MigrationWrittenRange[] = [];
  for (const [entityType, ids] of byType.entries()) {
    if (ids.size === 0) continue;
    const sorted = [...ids].sort();
    ranges.push({
      entityType,
      count: sorted.length,
      firstId: sorted[0] ?? null,
      lastId: sorted.at(-1) ?? null,
      ids: sorted,
    });
  }
  return ranges.sort((a, b) => a.entityType.localeCompare(b.entityType));
}

export function recordWrittenEntityId(
  byType: Map<OpenEntityType, Set<string>>,
  entityType: OpenEntityType,
  entityId: string,
): void {
  let ids = byType.get(entityType);
  if (!ids) {
    ids = new Set<string>();
    byType.set(entityType, ids);
  }
  ids.add(entityId);
}

/** Adapts Desktop's mutable migration state into a validated `@inkade/migration-core` checkpoint. */
function toCoreCheckpoint(
  state: MutableMigrationState,
  runId: string,
  updatedAt: string,
): CoreMigrationCheckpoint {
  const base = createInitialCheckpoint({
    runId,
    clientId: state.clientId,
    mode: state.mode,
    targetWorkspaceId: state.targetWorkspaceId,
    updatedAt,
  });
  const lastPhase = state.phaseProgress.at(-1)?.phase;
  const phase: MigrationPhase = lastPhase ? DESKTOP_TO_CORE_PHASE[lastPhase] : "preflight";
  const attachmentMapEntries: Array<readonly [string, string]> = [];
  for (const attId of state.completedAttachmentIds) {
    attachmentMapEntries.push([attId, state.idMap.get(attId) ?? attId]);
  }
  const candidate: CoreMigrationCheckpoint = {
    ...base,
    storageVersion: state.storageVersion,
    protocolVersion: state.protocolVersion,
    phase,
    blankTargetVerified: state.blankTargetVerified,
    nextClientSeq: state.nextClientSeq,
    idMapEntries: Array.from(state.idMap.entries()),
    redirectedEntries: Array.from(state.redirectedDocuments.entries()),
    attachmentMapEntries,
    completedBlobSha256s: Array.from(state.completedBlobSha256s),
    completedMutationIds: Array.from(state.completedMutationIds),
    completedAttachmentIds: Array.from(state.completedAttachmentIds),
    skippedAttachmentIds: Array.from(state.skippedAttachmentIds),
    writtenRanges: buildWrittenRanges(state.writtenEntityIdsByType),
    phaseHistory:
      state.phaseProgress.length > 0
        ? state.phaseProgress.map((entry) => ({
            phase: DESKTOP_TO_CORE_PHASE[entry.phase],
            updatedAt: entry.completedAt,
            ...(entry.label ? { detail: entry.label } : {}),
          }))
        : base.phaseHistory,
    updatedAt,
  };
  const checked = validateMigrationCheckpoint(candidate);
  if (!checked.ok) return advanceCheckpointPhase(base, phase, updatedAt);
  return checked.checkpoint;
}

/** Projects updates from `@inkade/migration-core`'s checkpoint back into Desktop runtime state. */
function syncCoreCheckpointIntoState(
  coreCp: CoreMigrationCheckpoint,
  state: MutableMigrationState,
): void {
  state.nextClientSeq = Math.max(state.nextClientSeq, coreCp.nextClientSeq);
  state.blankTargetVerified = coreCp.blankTargetVerified || state.blankTargetVerified;
  if (coreCp.targetWorkspaceId) {
    state.targetWorkspaceId = coreCp.targetWorkspaceId as MutableMigrationState["targetWorkspaceId"];
  }
  for (const [k, v] of coreCp.idMapEntries) {
    if (v !== k || !state.idMap.has(k)) state.idMap.set(k, v);
  }
  for (const [k, v] of coreCp.redirectedEntries) state.redirectedDocuments.set(k, v);
  for (const sha of coreCp.completedBlobSha256s) state.completedBlobSha256s.add(sha);
  for (const mutId of coreCp.completedMutationIds) state.completedMutationIds.add(mutId);
  for (const attId of coreCp.completedAttachmentIds) state.completedAttachmentIds.add(attId);
  for (const attId of coreCp.skippedAttachmentIds) state.skippedAttachmentIds.add(attId);
}

/** Wraps Desktop's checkpoint store so `@inkade/migration-core` owns checkpoint transitions. */
export function createCoreCheckpointStoreAdapter(params: {
  readonly runId: string;
  readonly state: MutableMigrationState;
  readonly desktopStore?: MigrationCheckpointStore | undefined;
  readonly desktopKey: string;
  readonly nowIso: () => string;
  readonly hasPriorCheckpoint: boolean;
  readonly buildSnapshot: () => MigrationCheckpoint;
}): CoreMigrationCheckpointStore {
  let loadedOnce = false;
  return {
    load() {
      if (loadedOnce || !params.hasPriorCheckpoint) return Promise.resolve(null);
      loadedOnce = true;
      return Promise.resolve(toCoreCheckpoint(params.state, params.runId, params.nowIso()));
    },
    async save(_key, coreCp) {
      syncCoreCheckpointIntoState(coreCp, params.state);
      if (params.desktopStore) {
        await params.desktopStore.save(params.desktopKey, params.buildSnapshot());
      }
    },
  };
}

/** In-process store for tests and thin hosts that hand the checkpoint back to the caller. */
export class InMemoryMigrationCheckpointStore implements MigrationCheckpointStore {
  private readonly rows = new Map<string, MigrationCheckpoint>();

  load(key: string): Promise<Partial<MigrationCheckpoint> | null> {
    return Promise.resolve(this.rows.get(key) ?? null);
  }

  save(key: string, checkpoint: MigrationCheckpoint): Promise<void> {
    this.rows.set(key, checkpoint);
    return Promise.resolve();
  }
}
