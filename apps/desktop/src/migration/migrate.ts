import { isSystemSpaceId } from "@inkade/core";
import {
  asMutableState,
  createMigrationContext,
  createSnapshotCheckpoint,
  emitProgress,
  resolveTargetWorkspaceId,
} from "./state.ts";
import { isUserVisibleRemoteDocument, pullBootstrapBundle } from "./pull.ts";
import { buildMergeCollisionIdMap } from "./remap.ts";
import {
  migrateAttachments,
  prepareDocumentPayloads,
  uploadOversizeBlobs,
} from "./attachments.ts";
import { pushAllEntityTiers } from "./tiers.ts";
import { LocalToRemoteMigrationError } from "./types.ts";
import type {
  MigrateLocalToRemoteInput,
  MigrateLocalToRemoteResult,
  MigrationRemapPlan,
  MutableMigrationState,
} from "./types.ts";

function buildRemapPlan(
  input: MigrateLocalToRemoteInput,
  state: MutableMigrationState,
  localBundle: Awaited<ReturnType<typeof pullBootstrapBundle>>,
  remoteBundle: Awaited<ReturnType<typeof pullBootstrapBundle>>,
  warnings: string[],
): MigrationRemapPlan {
  if (input.mode === "merge_existing") {
    const mergePlan = buildMergeCollisionIdMap(localBundle, remoteBundle, state, warnings);
    return {
      spaceSlugByLocalId: mergePlan.spaceSlugByLocalId,
      skipSpaceIds: mergePlan.skipSpaceIds,
      skipCreateDocumentIds: mergePlan.skipCreateDocumentIds,
    };
  }

  const remoteSystemSpace = remoteBundle.spaces.find((s) => isSystemSpaceId(s.id));
  const spaceSlugByLocalId = new Map<string, string>();
  const skipSpaceIds = new Set<string>();
  for (const space of localBundle.spaces) {
    spaceSlugByLocalId.set(space.id, space.slug);
    if (isSystemSpaceId(space.id) && remoteSystemSpace) {
      if (space.id !== remoteSystemSpace.id) {
        state.idMap.set(space.id, remoteSystemSpace.id);
      }
      skipSpaceIds.add(space.id);
    }
  }
  return {
    spaceSlugByLocalId,
    skipSpaceIds,
    skipCreateDocumentIds: new Set<string>(),
  };
}

/**
 * Executes a resumable, causally-ordered Mode C Local -> Remote migration from a Desktop local
 * sidecar client into either a blank remote workspace (`blank_remote`) or an existing remote
 * workspace (`merge_existing`) with full workspace/entity/reference ID remapping.
 */
export async function migrateLocalToRemote(
  input: MigrateLocalToRemoteInput,
): Promise<MigrateLocalToRemoteResult> {
  const state = asMutableState(input);
  const nowIso = (input.nowIso ?? (() => new Date().toISOString()))();
  const warnings: string[] = [];
  const isResuming =
    state.completedMutationIds.size > 0 ||
    state.completedAttachmentIds.size > 0 ||
    state.completedBlobSha256s.size > 0;

  emitProgress(input.onProgress, { phase: "pulling_local", done: 0, total: 1 });
  const localBundle = await pullBootstrapBundle(input.localClient, state.clientId, state);
  emitProgress(input.onProgress, { phase: "pulling_local", done: 1, total: 1 });

  emitProgress(input.onProgress, { phase: "inspecting_remote", done: 0, total: 1 });
  const remoteBundle = await pullBootstrapBundle(input.remoteClient, state.clientId, state);
  const targetWorkspaceId = await resolveTargetWorkspaceId(input, localBundle, remoteBundle, state);
  emitProgress(input.onProgress, { phase: "inspecting_remote", done: 1, total: 1 });

  if (input.mode === "blank_remote" && !isResuming) {
    const existingRemoteUserDocs = remoteBundle.documents.filter(isUserVisibleRemoteDocument);
    if (existingRemoteUserDocs.length > 0) {
      throw new LocalToRemoteMigrationError(
        "REMOTE_WORKSPACE_NOT_EMPTY",
        `Target remote workspace ${targetWorkspaceId} already contains ${existingRemoteUserDocs.length} user document(s). Select "merge_existing" mode instead of "blank_remote".`,
        createSnapshotCheckpoint(state),
      );
    }
  }

  emitProgress(input.onProgress, { phase: "remapping", done: 0, total: 1 });
  const remapPlan = buildRemapPlan(input, state, localBundle, remoteBundle, warnings);
  emitProgress(input.onProgress, { phase: "remapping", done: 1, total: 1 });

  const ctx = createMigrationContext(
    input,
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
  const migratedEntitiesByType = await pushAllEntityTiers(ctx, docPlan);
  const { uploadedAttachments, skippedAttachments } = await migrateAttachments(ctx);

  emitProgress(input.onProgress, { phase: "complete", done: 1, total: 1 });

  const remappedIdsCount = Array.from(state.idMap.entries()).filter(
    ([oldId, newId]) => oldId !== newId,
  ).length;
  const migratedEntities =
    migratedEntitiesByType.spaces +
    migratedEntitiesByType.propertySchemas +
    migratedEntitiesByType.templates +
    migratedEntitiesByType.documents +
    migratedEntitiesByType.outlineNodes +
    migratedEntitiesByType.highlights +
    migratedEntitiesByType.highlightComments +
    migratedEntitiesByType.savedViews +
    (migratedEntitiesByType.workspaceTags ?? 0) +
    migratedEntitiesByType.preferences;

  return {
    mode: input.mode,
    targetWorkspaceId,
    remappedIdsCount,
    migratedEntities,
    migratedEntitiesByType,
    uploadedAttachments,
    skippedAttachments,
    warnings,
    checkpoint: createSnapshotCheckpoint(state),
    idMap: new Map(state.idMap),
  };
}
