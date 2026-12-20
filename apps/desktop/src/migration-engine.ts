/**
 * Public entry for the Mode C local -> remote migration engine.
 *
 * The orchestration below is the canonical implementation; cohesive stages live under
 * `./migration/` and this module owns the public result/error surface consumed by the
 * desktop bridge.
 */
import { assertRegistryComplete, MIGRATION_TARGET_STATES, type WorkspaceId } from "@inkade/core";
import {
  migrateAttachments,
  prepareDocumentPayloads,
  uploadOversizeBlobs,
} from "./migration/attachments.ts";
import { resolveCheckpointKey } from "./migration/checkpoint.ts";
import { isUserVisibleRemoteDocument, pullBootstrapBundle } from "./migration/pull.ts";
import { reconcileMigrationCounts } from "./migration/reconcile.ts";
import { buildBlankRemotePlan, buildMergeCollisionIdMap } from "./migration/remap-collisions.ts";
import {
  asMutableState,
  createMigrationContext,
  createSnapshotCheckpoint,
  emitProgress,
  recordPhaseProgress,
  resolveTargetWorkspaceId,
} from "./migration/state.ts";
import { pushAllEntityTiers } from "./migration/tiers.ts";
import {
  LocalToRemoteMigrationError,
  type AssignedTaskFieldsEntry,
  type MigrateLocalToRemoteInput,
  type MigrateLocalToRemoteResult,
  type MigrationProgressEvent,
  type MigrationReconciliationReport,
  type MigratedEntitiesBreakdown,
  type MigrationRemapPlan,
  type MutableMigrationState,
  type PulledWorkspaceBundle,
} from "./migration/types.ts";

/**
 * Fails closed unless the remote target is an unseeded empty workspace, or the caller supplied an
 * explicit `clear_pristine_seeds` policy and the server re-verified every seed fingerprint inside
 * its own transaction. Nothing is written before this check passes.
 */
async function enforceBlankRemoteTarget(
  input: MigrateLocalToRemoteInput,
  state: MutableMigrationState,
  targetWorkspaceId: WorkspaceId,
  remoteBundle: PulledWorkspaceBundle,
): Promise<PulledWorkspaceBundle> {
  const seedApi = input.remoteClient.migration;
  if (seedApi) {
    let preflight = await seedApi.preflight();
    if (preflight.state === MIGRATION_TARGET_STATES.byKey.HasUserContent) {
      throw new LocalToRemoteMigrationError(
        "REMOTE_WORKSPACE_NOT_EMPTY",
        `Target remote workspace ${targetWorkspaceId} contains ${preflight.userDocumentCount} user document(s), ${preflight.userTaskCount} task(s) and ${preflight.userProjectCount} project(s). Select "merge_existing" or use an unseeded target instead of "blank_remote".`,
        createSnapshotCheckpoint(state),
      );
    }
    if (preflight.state === MIGRATION_TARGET_STATES.byKey.PristineSeededOnly) {
      if (input.blankRemoteSeedPolicy !== "clear_pristine_seeds") {
        throw new LocalToRemoteMigrationError(
          "REMOTE_WORKSPACE_PRISTINE_SEEDS",
          `Target remote workspace ${targetWorkspaceId} contains ${preflight.pristineSeedDocuments.length} unedited seed document(s). Choose "merge_existing", use an unseeded target, or explicitly authorize clearing pristine seeds.`,
          createSnapshotCheckpoint(state),
        );
      }
      await seedApi.purgePristineSeeds({
        documentIds: preflight.pristineSeedDocuments.map((seed) => seed.documentId),
      });
      preflight = await seedApi.preflight();
      if (preflight.state !== MIGRATION_TARGET_STATES.byKey.TrulyEmpty) {
        throw new LocalToRemoteMigrationError(
          "REMOTE_WORKSPACE_NOT_EMPTY",
          `Target remote workspace ${targetWorkspaceId} is not empty after the pristine-seed purge; refusing to migrate.`,
          createSnapshotCheckpoint(state),
        );
      }
      return pullBootstrapBundle(input.remoteClient, state.clientId, state);
    }
    return remoteBundle;
  }

  const existingRemoteUserDocs = remoteBundle.documents.filter(isUserVisibleRemoteDocument);
  if (existingRemoteUserDocs.length > 0) {
    throw new LocalToRemoteMigrationError(
      "REMOTE_WORKSPACE_NOT_EMPTY",
      `Target remote workspace ${targetWorkspaceId} already contains ${existingRemoteUserDocs.length} user document(s). Select "merge_existing" mode instead of "blank_remote".`,
      createSnapshotCheckpoint(state),
    );
  }
  const existingRemoteTasks = remoteBundle.tasks.filter((t) => t.trashedAt === null);
  const existingRemoteProjects = remoteBundle.projects.filter((p) => p.archivedAt === null);
  if (existingRemoteTasks.length > 0 || existingRemoteProjects.length > 0) {
    throw new LocalToRemoteMigrationError(
      "REMOTE_WORKSPACE_NOT_EMPTY",
      `Target remote workspace ${targetWorkspaceId} already contains ${existingRemoteProjects.length} project(s) and ${existingRemoteTasks.length} task(s). Select "merge_existing" mode instead of "blank_remote".`,
      createSnapshotCheckpoint(state),
    );
  }
  return remoteBundle;
}

function buildRemapPlan(
  input: MigrateLocalToRemoteInput,
  state: MutableMigrationState,
  localBundle: PulledWorkspaceBundle,
  remoteBundle: PulledWorkspaceBundle,
  warnings: string[],
): MigrationRemapPlan {
  if (input.mode === "merge_existing") {
    return buildMergeCollisionIdMap(localBundle, remoteBundle, state, warnings);
  }
  return buildBlankRemotePlan(localBundle, remoteBundle, state);
}

function buildMigrationResult(
  input: MigrateLocalToRemoteInput,
  state: MutableMigrationState,
  targetWorkspaceId: WorkspaceId,
  migratedEntitiesByType: MigratedEntitiesBreakdown,
  reconciliation: MigrationReconciliationReport,
  warnings: readonly string[],
  uploadedAttachments: number,
  skippedAttachments: number,
): MigrateLocalToRemoteResult {
  const remappedIdsCount = Array.from(state.idMap.entries()).filter(
    ([oldId, newId]) => oldId !== newId,
  ).length;
  const migratedEntities =
    migratedEntitiesByType.objectTypes +
    migratedEntitiesByType.spaces +
    migratedEntitiesByType.workflowStates +
    migratedEntitiesByType.projects +
    migratedEntitiesByType.projectMilestones +
    migratedEntitiesByType.documents +
    migratedEntitiesByType.customObjects +
    migratedEntitiesByType.outlineNodes +
    migratedEntitiesByType.tasks +
    migratedEntitiesByType.entityTags +
    migratedEntitiesByType.entityComments +
    migratedEntitiesByType.entityLinks +
    migratedEntitiesByType.objectBlobs +
    migratedEntitiesByType.entityPropertySchemas +
    migratedEntitiesByType.documentTemplates +
    migratedEntitiesByType.savedViews +
    migratedEntitiesByType.workspaceTags +
    migratedEntitiesByType.userPreferences;
  const assignedTaskFields: Record<string, AssignedTaskFieldsEntry> = {};
  for (const [taskId, entry] of state.assignedTaskFields.entries()) {
    assignedTaskFields[taskId] = entry;
  }
  return {
    mode: input.mode,
    targetWorkspaceId,
    remappedIdsCount,
    migratedEntities,
    migratedEntitiesByType,
    reconciliation,
    assignedTaskFields,
    uploadedAttachments,
    skippedAttachments,
    warnings: [...warnings],
    checkpoint: createSnapshotCheckpoint(state),
    idMap: new Map(state.idMap),
  };
}

/**
 * Executes a resumable, causally-ordered Mode C Local -> Remote migration from a Desktop local
 * sidecar client into either a blank remote workspace (`blank_remote`) or an existing remote
 * workspace (`merge_existing`) using `@inkade/core`'s `ENTITY_REGISTRY` across all Sync V3 tiers,
 * enforcing fail-closed bidirectional source/target row-count reconciliation before completion.
 *
 * Progress, applied entity ids and per-type written ranges are folded into a durable checkpoint
 * after every stage. A failure rethrows with the exact written range and leaves the checkpoint
 * persisted so a later run with the same `checkpointStore`/`checkpointKey` resumes idempotently.
 */
export async function migrateLocalToRemote(
  input: MigrateLocalToRemoteInput,
): Promise<MigrateLocalToRemoteResult> {
  assertRegistryComplete();
  const checkpointKey = resolveCheckpointKey(input);
  const store = input.checkpointStore;
  const loadedCheckpoint =
    input.checkpoint ?? (store ? (await store.load(checkpointKey)) ?? undefined : undefined);
  const state = asMutableState({ ...input, checkpoint: loadedCheckpoint });
  const nowIso = (input.nowIso ?? (() => new Date().toISOString()))();
  const warnings: string[] = [];
  const isResuming =
    state.completedMutationIds.size > 0 ||
    state.completedAttachmentIds.size > 0 ||
    state.completedBlobSha256s.size > 0 ||
    state.phaseProgress.length > 0;

  const persistCheckpoint = async (): Promise<void> => {
    if (store) await store.save(checkpointKey, createSnapshotCheckpoint(state));
  };
  const trackedInput = {
    ...input,
    onProgress: (event: MigrationProgressEvent): void => {
      recordPhaseProgress(state, event, nowIso);
      input.onProgress?.(event);
    },
  };

  try {
    emitProgress(trackedInput.onProgress, { phase: "pulling_local", done: 0, total: 1 });
    const localBundle = await pullBootstrapBundle(trackedInput.localClient, state.clientId, state);
    emitProgress(trackedInput.onProgress, { phase: "pulling_local", done: 1, total: 1 });
    await persistCheckpoint();

    emitProgress(trackedInput.onProgress, { phase: "inspecting_remote", done: 0, total: 1 });
    let remoteBundle = await pullBootstrapBundle(trackedInput.remoteClient, state.clientId, state);
    const targetWorkspaceId = await resolveTargetWorkspaceId(
      trackedInput,
      localBundle,
      remoteBundle,
      state,
    );
    emitProgress(trackedInput.onProgress, { phase: "inspecting_remote", done: 1, total: 1 });
    await persistCheckpoint();

    if (input.mode === "blank_remote" && !state.blankTargetVerified) {
      remoteBundle = await enforceBlankRemoteTarget(
        trackedInput,
        state,
        targetWorkspaceId,
        remoteBundle,
      );
      state.blankTargetVerified = true;
      await persistCheckpoint();
    }

    emitProgress(trackedInput.onProgress, { phase: "remapping", done: 0, total: 1 });
    const remapPlan = buildRemapPlan(trackedInput, state, localBundle, remoteBundle, warnings);
    emitProgress(trackedInput.onProgress, { phase: "remapping", done: 1, total: 1 });
    await persistCheckpoint();

    const ctx = createMigrationContext(
      trackedInput,
      state,
      localBundle,
      remoteBundle,
      targetWorkspaceId,
      nowIso,
      warnings,
      isResuming,
      remapPlan,
    );

    const docPlan = prepareDocumentPayloads(ctx);
    await uploadOversizeBlobs(ctx, docPlan.oversizeDocs);
    await persistCheckpoint();
    const { uploadedAttachments, skippedAttachments } = await migrateAttachments(ctx);
    await persistCheckpoint();
    const migratedEntitiesByType = await pushAllEntityTiers(
      ctx,
      docPlan,
      uploadedAttachments + skippedAttachments,
    );
    await persistCheckpoint();
    const reconciliation = await reconcileMigrationCounts(ctx, migratedEntitiesByType);

    emitProgress(trackedInput.onProgress, { phase: "complete", done: 1, total: 1 });

    await persistCheckpoint();
    return buildMigrationResult(
      input,
      state,
      targetWorkspaceId,
      migratedEntitiesByType,
      reconciliation,
      warnings,
      uploadedAttachments,
      skippedAttachments,
    );
  } catch (error) {
    // Always leave a durable, resumable record of the exact range that was written.
    await persistCheckpoint().catch(() => undefined);
    if (error instanceof LocalToRemoteMigrationError) throw error;
    throw new LocalToRemoteMigrationError(
      "MIGRATION_STEP_FAILED",
      `Migration failed at phase ${state.phaseProgress.at(-1)?.phase ?? "unknown"}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      createSnapshotCheckpoint(state),
      error,
    );
  }
}

export { LocalToRemoteMigrationError };
export type {
  BlankRemoteSeedPolicy,
  AssignedTaskFieldsEntry,
  EntityTypeReconciliationEntry,
  LocalToRemoteMigrationMode,
  MigrationProgressPhase,
  MigrationProgressEvent,
  MigrationClientLike,
  MigrationCheckpoint,
  MigratedEntitiesBreakdown,
  MigrationReconciliationReport,
  MigrateLocalToRemoteInput,
  MigrateLocalToRemoteResult,
  MigrationErrorCode,
  MigrationTargetPreflight,
} from "./migration/types.ts";
