import { assertRegistryComplete } from "@inkade/core";
import {
  migrateAttachments,
  prepareDocumentPayloads,
  uploadOversizeBlobs,
} from "./attachments.ts";
import { resolveCheckpointKey } from "./checkpoint.ts";
import { isUserVisibleRemoteDocument, pullBootstrapBundle } from "./pull.ts";
import { reconcileMigrationCounts } from "./reconcile.ts";
import { buildBlankRemotePlan, buildMergeCollisionIdMap } from "./remap-collisions.ts";
import {
  asMutableState,
  createMigrationContext,
  createSnapshotCheckpoint,
  emitProgress,
  recordPhaseProgress,
  resolveTargetWorkspaceId,
} from "./state.ts";
import { pushAllEntityTiers } from "./tiers.ts";
import {
  LocalToRemoteMigrationError,
  type AssignedTaskFieldsEntry,
  type MigrateLocalToRemoteInput,
  type MigrateLocalToRemoteResult,
  type MigrationProgressEvent,
  type MigrationRemapPlan,
  type MutableMigrationState,
  type PulledWorkspaceBundle,
} from "./types.ts";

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

/**
 * Executes a resumable, causally-ordered Mode C Local -> Remote migration from a Desktop local
 * sidecar client into either a blank remote workspace (`blank_remote`) or an existing remote
 * workspace (`merge_existing`) using `@inkade/core`'s `ENTITY_REGISTRY` across all V2 tiers,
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
    const remoteBundle = await pullBootstrapBundle(trackedInput.remoteClient, state.clientId, state);
    const targetWorkspaceId = await resolveTargetWorkspaceId(
      trackedInput,
      localBundle,
      remoteBundle,
      state,
    );
    emitProgress(trackedInput.onProgress, { phase: "inspecting_remote", done: 1, total: 1 });
    await persistCheckpoint();

    if (input.mode === "blank_remote" && !isResuming) {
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

    const remappedIdsCount = Array.from(state.idMap.entries()).filter(
      ([oldId, newId]) => oldId !== newId,
    ).length;
    const migratedEntities =
      migratedEntitiesByType.spaces +
      migratedEntitiesByType.workflowStates +
      migratedEntitiesByType.projects +
      migratedEntitiesByType.projectMilestones +
      migratedEntitiesByType.documents +
      migratedEntitiesByType.outlineNodes +
      migratedEntitiesByType.tasks +
      migratedEntitiesByType.entityTags +
      migratedEntitiesByType.entityComments +
      migratedEntitiesByType.entityLinks +
      migratedEntitiesByType.entityAttachments +
      migratedEntitiesByType.entityPropertySchemas +
      migratedEntitiesByType.documentTemplates +
      migratedEntitiesByType.savedViews +
      migratedEntitiesByType.workspaceTags +
      migratedEntitiesByType.userPreferences;

    const assignedTaskFields: Record<string, AssignedTaskFieldsEntry> = {};
    for (const [taskId, entry] of state.assignedTaskFields.entries()) {
      assignedTaskFields[taskId] = entry;
    }

    await persistCheckpoint();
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
      warnings,
      checkpoint: createSnapshotCheckpoint(state),
      idMap: new Map(state.idMap),
    };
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
