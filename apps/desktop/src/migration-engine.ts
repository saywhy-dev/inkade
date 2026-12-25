/**
 * Public entry for the Mode C local -> remote migration engine.
 *
 * Orchestration, preflight, Tier 0–6 topology sorting, collision planning, fenced Markdown
 * attachment rewriting, checkpoint state machine, and symmetric reconciliation delegate to
 * `@inkade/migration-core` and `@inkade/core/pure`; this module owns Desktop's thin
 * Sidecar / Remote HTTP I/O adapter and public bridge contract.
 */
import {
  asAttachmentId,
  asDocumentId,
  assertRegistryComplete,
  CORE_ENTITY_TYPES,
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  MIGRATION_TARGET_STATES,
  sha256Hex,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_OP_NAMES,
  type SyncPushRequest,
  type WorkspaceId,
} from "@inkade/core";
import {
  MigrationOrchestratorError,
  runMigrationOrchestrator,
  type MigrationAttachmentRecord,
  type MigrationTargetPreflightInfo,
} from "@inkade/migration-core";
import {
  prepareDocumentPayloads,
  uploadOversizeBlobs,
  type DocumentPayloadPlan,
  type OversizeDocPayload,
} from "./migration/attachments.ts";
import {
  CORE_TO_DESKTOP_PHASE,
  createCoreCheckpointStoreAdapter,
  resolveCheckpointKey,
} from "./migration/checkpoint.ts";
import { isUserVisibleRemoteDocument, pullBootstrapBundle } from "./migration/pull.ts";
import { reconcileMigrationCounts } from "./migration/reconcile.ts";
import {
  buildBlankRemotePlan,
  buildMergeCollisionIdMap,
  bundleToTopologicalNodes,
} from "./migration/remap-collisions.ts";
import {
  asMutableState,
  createMigrationContext,
  createSnapshotCheckpoint,
  emitProgress,
  recordPhaseProgress,
  resolveRemotePrincipalKey,
  resolveTargetWorkspaceId,
} from "./migration/state.ts";
import { runDesktopStorageMigration } from "./migration/storage-migration.ts";
import {
  flushDeferredAssetAnnotations,
  pushDocumentArtifactTier,
  pushDocumentAssetTier,
  pushTaskReminderTier,
  type DeferredAssetAnnotationInput,
} from "./migration/tiers-class-b.ts";
import { attestAndLinkDeferredGuidance } from "./migration/tiers-work.ts";
import { buildMigratedBreakdown, createDesktopSourcePlan } from "./migration/tiers.ts";
import {
  LocalToRemoteMigrationError,
  type AssignedTaskFieldsEntry,
  type MigrateLocalToRemoteInput,
  type MigrateLocalToRemoteResult,
  type MigratedEntitiesBreakdown,
  type MigrationCheckpoint,
  type MigrationErrorCode,
  type MigrationProgressEvent,
  type MigrationReconciliationReport,
  type MigrationRemapPlan,
  type MutableMigrationState,
  type PulledWorkspaceBundle,
} from "./migration/types.ts";

const SAFE_PUSH_BATCH_BYTES = Math.min(SYNC_MAX_BATCH_BYTES, 440 * 1024);

function collectDynamicOversizeBlobs(
  request: SyncPushRequest,
  docPlan: DocumentPayloadPlan,
  completedBlobSha256s: ReadonlySet<string>,
): OversizeDocPayload[] {
  const dynamicBlobs: OversizeDocPayload[] = [];
  const seenShas = new Set<string>();
  for (const env of request.mutations) {
    let sha: string | undefined;
    if (
      env.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert &&
      env.op.entityType === CORE_ENTITY_TYPES.byKey.Document &&
      "contentBlobSha256" in env.op.payload
    ) {
      sha = env.op.payload.contentBlobSha256;
    } else if (env.op.op === SYNC_OP_NAMES.byKey.ProsePatch && env.op.contentBlobSha256) {
      sha = env.op.contentBlobSha256;
    }
    if (!sha || seenShas.has(sha) || completedBlobSha256s.has(sha)) continue;
    const entry = docPlan.oversizeDocBySha256.get(sha);
    if (!entry) continue;
    seenShas.add(sha);
    dynamicBlobs.push(entry);
  }
  return dynamicBlobs;
}

function buildRemapPlan(
  input: MigrateLocalToRemoteInput,
  state: MutableMigrationState,
  localBundle: PulledWorkspaceBundle,
  remoteBundle: PulledWorkspaceBundle,
  warnings: string[],
): MigrationRemapPlan {
  return input.mode === "merge_existing"
    ? buildMergeCollisionIdMap(localBundle, remoteBundle, state, warnings)
    : buildBlankRemotePlan(localBundle, remoteBundle, state);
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

async function loadOrMigrateCheckpoint(
  input: MigrateLocalToRemoteInput,
  checkpointKey: string,
): Promise<Partial<MigrationCheckpoint> | undefined> {
  const store = input.checkpointStore;
  const loadedCheckpoint =
    input.checkpoint ?? (store ? (await store.load(checkpointKey)) ?? undefined : undefined);
  if (loadedCheckpoint === undefined) return undefined;

  const hasState =
    loadedCheckpoint.clientId !== undefined ||
    loadedCheckpoint.nextClientSeq !== undefined ||
    (loadedCheckpoint.completedMutationIds?.length ?? 0) > 0 ||
    (loadedCheckpoint.writtenRanges?.length ?? 0) > 0 ||
    (loadedCheckpoint.phaseProgress?.length ?? 0) > 0;
  const isUnversionedLegacy =
    hasState &&
    loadedCheckpoint.storageVersion === undefined &&
    loadedCheckpoint.protocolVersion === undefined;
  const hasIncompatibleStorage =
    loadedCheckpoint.storageVersion !== undefined &&
    loadedCheckpoint.storageVersion < LOCAL_SYNC_STORAGE_VERSION;
  const hasIncompatibleProtocol =
    loadedCheckpoint.protocolVersion !== undefined &&
    loadedCheckpoint.protocolVersion !== SYNC_MAX_PROTOCOL_VERSION;
  if (!isUnversionedLegacy && !hasIncompatibleStorage && !hasIncompatibleProtocol) {
    return loadedCheckpoint;
  }

  if (input.autoMigrateStorage) {
    const migrated = await runDesktopStorageMigration({
      fs: input.autoMigrateStorage.fs,
      targetDir: input.autoMigrateStorage.targetDir,
      checkpointStore: store,
      checkpointKey,
      mirrorController: input.autoMigrateStorage.mirrorController,
      fromStorageVersion: loadedCheckpoint.storageVersion ?? LEGACY_LOCAL_SYNC_STORAGE_VERSION,
      toStorageVersion: LOCAL_SYNC_STORAGE_VERSION,
      toProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      nowIso: input.nowIso,
    });
    return migrated.checkpoint ?? loadedCheckpoint;
  }

  const preserved = createSnapshotCheckpoint(asMutableState({ ...input, checkpoint: loadedCheckpoint }));
  throw new LocalToRemoteMigrationError(
    "STORAGE_MIGRATION_REQUIRED",
    `Desktop MigrationCheckpoint requires v3->v4 storage migration before resuming (storageVersion=${String(loadedCheckpoint.storageVersion)}, protocolVersion=${String(loadedCheckpoint.protocolVersion)}, expected protocolVersion=${SYNC_MAX_PROTOCOL_VERSION}).`,
    {
      ...preserved,
      ...(loadedCheckpoint.storageVersion !== undefined ? { storageVersion: loadedCheckpoint.storageVersion } : {}),
      ...(loadedCheckpoint.protocolVersion !== undefined ? { protocolVersion: loadedCheckpoint.protocolVersion } : {}),
    },
  );
}

async function readDesktopPreflightInfo(
  input: MigrateLocalToRemoteInput,
  remoteBundle: PulledWorkspaceBundle,
  targetWorkspaceId: WorkspaceId,
  workspaceSchemaVersion: number | null,
): Promise<MigrationTargetPreflightInfo> {
  const seedApi = input.remoteClient.migration;
  if (seedApi) {
    const preflight = await seedApi.preflight();
    const isPristine = preflight.state === MIGRATION_TARGET_STATES.byKey.PristineSeededOnly;
    return {
      targetWorkspaceId,
      workspaceSchemaVersion,
      userDocumentCount: preflight.userDocumentCount,
      userTaskCount: preflight.userTaskCount,
      userProjectCount: preflight.userProjectCount,
      pristineSeedDocumentIds: isPristine
        ? preflight.pristineSeedDocuments.map((seed) => seed.documentId)
        : [],
      targetSpaceIds: remoteBundle.spaces.map((s) => s.id),
    };
  }
  return {
    targetWorkspaceId,
    workspaceSchemaVersion,
    userDocumentCount: remoteBundle.documents.filter(isUserVisibleRemoteDocument).length,
    userTaskCount: remoteBundle.tasks.filter((t) => t.trashedAt === null).length,
    userProjectCount: remoteBundle.projects.filter((p) => p.archivedAt === null).length,
    pristineSeedDocumentIds: [],
    targetSpaceIds: remoteBundle.spaces.map((s) => s.id),
  };
}

function mapOrchestratorError(
  error: MigrationOrchestratorError,
  state: MutableMigrationState,
  checkpointKey: string,
): LocalToRemoteMigrationError {
  if (error.checkpointPersistError !== undefined) {
    console.warn("[desktop-migration] failed persisting failure checkpoint", {
      checkpointKey,
      phase: state.phaseProgress.at(-1)?.phase ?? "unknown",
      err: error.checkpointPersistError,
    });
  }
  if (error.cause instanceof LocalToRemoteMigrationError) {
    return error.checkpointPersistError !== undefined
      ? new LocalToRemoteMigrationError(
          error.cause.code,
          error.cause.message,
          error.cause.checkpoint,
          error.cause.cause,
          error.checkpointPersistError,
        )
      : error.cause;
  }
  let code: MigrationErrorCode = "MIGRATION_STEP_FAILED";
  const firstBlocker = error.preflight?.blockers[0]?.code;
  if (error.code === "PREFLIGHT_BLOCKED") {
    if (firstBlocker === "REMOTE_WORKSPACE_PRISTINE_SEEDS") code = "REMOTE_WORKSPACE_PRISTINE_SEEDS";
    else if (firstBlocker === "REMOTE_WORKSPACE_NOT_EMPTY") code = "REMOTE_WORKSPACE_NOT_EMPTY";
    else if (firstBlocker === "SYNC_PROTOCOL_MISMATCH" || firstBlocker === "SYNC_MANIFEST_MISMATCH") {
      code = "SYNC_PROTOCOL_MISMATCH";
    }
  } else if (error.code === "PROTOCOL_MISMATCH" || error.code === "MANIFEST_MISMATCH") {
    code = "SYNC_PROTOCOL_MISMATCH";
  } else if (error.code === "RECONCILIATION_MISMATCH") {
    code = "RECONCILIATION_MISMATCH";
  } else if (error.code === "PUSH_REJECTED") {
    code = "SYNC_MUTATION_REJECTED";
  } else if (error.code === "STORAGE_MIGRATION_REQUIRED") {
    code = "STORAGE_MIGRATION_REQUIRED";
  }
  const message =
    code === "REMOTE_WORKSPACE_NOT_EMPTY" && !error.message.includes("merge_existing")
      ? `${error.message} Select "merge_existing" mode instead of "blank_remote".`
      : error.message;
  return new LocalToRemoteMigrationError(
    code,
    message,
    createSnapshotCheckpoint(state),
    error.cause ?? error,
    error.checkpointPersistError,
  );
}

async function executeDesktopMigration(params: {
  readonly input: MigrateLocalToRemoteInput;
  readonly trackedInput: MigrateLocalToRemoteInput;
  readonly checkpointKey: string;
  readonly state: MutableMigrationState;
  readonly nowIso: string;
  readonly warnings: string[];
  readonly isResuming: boolean;
  readonly persistCheckpoint: () => Promise<void>;
}): Promise<MigrateLocalToRemoteResult> {
  const { input, trackedInput, checkpointKey, state, nowIso, warnings, isResuming, persistCheckpoint } = params;
  emitProgress(trackedInput.onProgress, { phase: "pulling_local", done: 0, total: 1 });
  const localBundle = await pullBootstrapBundle(trackedInput.localClient, state.clientId, state);
  emitProgress(trackedInput.onProgress, { phase: "pulling_local", done: 1, total: 1 });
  await persistCheckpoint();

  emitProgress(trackedInput.onProgress, { phase: "inspecting_remote", done: 0, total: 1 });
  let remoteBundle = await pullBootstrapBundle(trackedInput.remoteClient, state.clientId, state);
  const targetWorkspaceId = await resolveTargetWorkspaceId(trackedInput, localBundle, remoteBundle, state);
  emitProgress(trackedInput.onProgress, { phase: "inspecting_remote", done: 1, total: 1 });
  await persistCheckpoint();

  const latestPref = [...localBundle.preferences].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
  const targetPrincipalKey = latestPref
    ? await resolveRemotePrincipalKey(trackedInput.remoteClient, latestPref.principalKey)
    : null;
  if (latestPref && targetPrincipalKey) state.idMap.set(latestPref.principalKey, targetPrincipalKey);
  if (localBundle.workspace) state.idMap.set(localBundle.workspace.id, targetWorkspaceId);

  emitProgress(trackedInput.onProgress, { phase: "remapping", done: 0, total: 1 });
  const remapPlan = buildRemapPlan(trackedInput, state, localBundle, remoteBundle, warnings);
  emitProgress(trackedInput.onProgress, { phase: "remapping", done: 1, total: 1 });
  await persistCheckpoint();

  let ctx = createMigrationContext(trackedInput, state, localBundle, remoteBundle, targetWorkspaceId, nowIso, warnings, isResuming, remapPlan);
  const docPlan = prepareDocumentPayloads(ctx);
  const sourcePlan = createDesktopSourcePlan(ctx, checkpointKey, docPlan, targetPrincipalKey);
  const attById = new Map(localBundle.attachments.map((att) => [att.id, att]));
  const attRecords: MigrationAttachmentRecord[] = localBundle.attachments.map((att) => ({
    localId: att.id, mappedId: state.idMap.get(att.id) ?? att.id,
    filename: att.filename, mimeType: att.mimeType, sha256: att.sha256,
  }));

  let targetListCalls = 0; let oversizeUploaded = false; let tier5ClassBUploaded = false;
  let documentArtifacts = 0; let documentAssets = 0; let uploadedAttachmentIdx = 0;
  let deferredAssetAnnotations: readonly DeferredAssetAnnotationInput[] = [];

  const coreResult = await runMigrationOrchestrator({
    mode: input.mode, runId: checkpointKey, clientId: state.clientId,
    blankRemoteSeedPolicy: input.blankRemoteSeedPolicy,
    pushConcurrency: 1, attachmentConcurrency: 1,
    maxBatchSize: SYNC_MAX_PUSH_BATCH_SIZE, maxBatchBytes: SAFE_PUSH_BATCH_BYTES,
    ignoreEntityTypes: sourcePlan.ignoreEntityTypes,
    extraToleratedEntityTypes: new Set<string>([CORE_ENTITY_TYPES.byKey.ObjectBlob]),
    nowIso: () => nowIso, checkpointKey,
    checkpointStore: createCoreCheckpointStoreAdapter({
      runId: checkpointKey, state, desktopStore: input.checkpointStore, desktopKey: checkpointKey,
      nowIso: () => nowIso, hasPriorCheckpoint: true, buildSnapshot: () => createSnapshotCheckpoint(state),
    }),
    onPhaseChange: (phase) => {
      if (phase !== "complete") emitProgress(trackedInput.onProgress, { phase: CORE_TO_DESKTOP_PHASE[phase], done: 0, total: 1 });
    },
    source: {
      listEntities: () => Promise.resolve(sourcePlan.sourceEntities),
      buildMutationOps: (record, opCtx) => sourcePlan.buildMutationOps(record, opCtx),
      listAttachments: () => Promise.resolve(attRecords),
      readAttachmentBytes: (localId) => trackedInput.localClient.attachments.download(asAttachmentId(localId)),
    },
    target: {
      getPreflightInfo: () => readDesktopPreflightInfo(trackedInput, remoteBundle, targetWorkspaceId, state.workspaceSchemaVersion),
      purgePristineSeeds: async (documentIds) => {
        if (!trackedInput.remoteClient.migration) {
          throw new LocalToRemoteMigrationError("REMOTE_WORKSPACE_PRISTINE_SEEDS", "Target remote workspace requires pristine-seed purge, but remoteClient.migration is unavailable.", createSnapshotCheckpoint(state));
        }
        await trackedInput.remoteClient.migration.purgePristineSeeds({ documentIds: documentIds.map((id) => asDocumentId(id)) });
        remoteBundle = await pullBootstrapBundle(trackedInput.remoteClient, state.clientId, state);
        ctx = createMigrationContext(trackedInput, state, localBundle, remoteBundle, targetWorkspaceId, nowIso, warnings, isResuming, remapPlan);
      },
      listEntities: async () => {
        targetListCalls += 1;
        const bundle = targetListCalls === 1 ? remoteBundle : await pullBootstrapBundle(trackedInput.remoteClient, state.clientId, state);
        const nodes = bundleToTopologicalNodes(bundle);
        for (const tag of bundle.workspaceTags) nodes.push({ entityType: "workspace_tag", id: tag.tagKey });
        const latest = bundle.preferences[0];
        if (latest) nodes.push({ entityType: "user_preferences", id: latest.principalKey });
        if (bundle.workspace) nodes.push({ entityType: "workspace", id: bundle.workspace.id });
        return nodes;
      },
      uploadAttachment: async (attInput) => {
        const att = attById.get(asAttachmentId(attInput.localId));
        const sha256 = attInput.sha256?.trim() ? attInput.sha256 : sha256Hex(attInput.bytes);
        await trackedInput.remoteClient.attachments.upload({
          id: asAttachmentId(attInput.mappedId), sha256, filename: attInput.filename,
          ...(attInput.mimeType ? { mimeType: attInput.mimeType } : {}),
          data: attInput.bytes, ...(typeof att?.extractedText === "string" ? { extractedText: att.extractedText } : {}),
        });
        uploadedAttachmentIdx += 1;
        emitProgress(trackedInput.onProgress, { phase: "migrating_attachments", done: uploadedAttachmentIdx, total: attRecords.length, currentItem: attInput.filename });
        return { remoteId: attInput.mappedId };
      },
      pushBatch: async (request, pushCtx) => {
        if (!oversizeUploaded && docPlan.oversizeDocs.length > 0 && pushCtx.tier >= 4) { oversizeUploaded = true; await uploadOversizeBlobs(ctx, docPlan.oversizeDocs); }
        // Upload any freshly rewritten oversize document blobs produced after live idMap redirects.
        const dynamicBlobs = collectDynamicOversizeBlobs(
          request,
          docPlan,
          ctx.state.completedBlobSha256s,
        );
        if (dynamicBlobs.length > 0) await uploadOversizeBlobs(ctx, dynamicBlobs);
        if (!tier5ClassBUploaded && pushCtx.tier >= 6) {
          tier5ClassBUploaded = true;
          documentArtifacts = await pushDocumentArtifactTier(ctx);
          const assetRes = await pushDocumentAssetTier(ctx, { deferAnnotations: true });
          documentAssets = assetRes.migrated;
          deferredAssetAnnotations = assetRes.deferredAnnotations;
        }
        return sourcePlan.registerObservedOutcome(request, await trackedInput.remoteClient.sync.push(request));
      },
    },
  });

  ctx.state.nextClientSeq = Math.max(ctx.state.nextClientSeq, coreResult.checkpoint.nextClientSeq);
  if (!oversizeUploaded && docPlan.oversizeDocs.length > 0) await uploadOversizeBlobs(ctx, docPlan.oversizeDocs);
  await attestAndLinkDeferredGuidance(ctx, docPlan);
  if (!tier5ClassBUploaded) {
    documentArtifacts = await pushDocumentArtifactTier(ctx);
    const assetRes = await pushDocumentAssetTier(ctx, { deferAnnotations: true });
    documentAssets = assetRes.migrated;
    deferredAssetAnnotations = assetRes.deferredAnnotations;
  }
  await flushDeferredAssetAnnotations(ctx, deferredAssetAnnotations);
  const taskReminders = await pushTaskReminderTier(ctx);
  warnings.push(...coreResult.warnings);

  const migratedEntitiesByType = buildMigratedBreakdown(ctx, coreResult.uploadedAttachments + coreResult.skippedAttachments, taskReminders, documentAssets, documentArtifacts);
  const reconciliation = await reconcileMigrationCounts(ctx, migratedEntitiesByType);
  emitProgress(trackedInput.onProgress, { phase: "complete", done: 1, total: 1 });
  await persistCheckpoint();
  return buildMigrationResult(input, state, targetWorkspaceId, migratedEntitiesByType, reconciliation, warnings, coreResult.uploadedAttachments, coreResult.skippedAttachments);
}

/**
 * Executes a resumable, causally-ordered Mode C Local -> Remote migration from a Desktop local
 * sidecar client into either a blank remote workspace (`blank_remote`) or an existing remote
 * workspace (`merge_existing`) via `@inkade/migration-core` and `@inkade/core/pure` primitives,
 * enforcing fail-closed bidirectional source/target row-count reconciliation before completion.
 */
export async function migrateLocalToRemote(
  input: MigrateLocalToRemoteInput,
): Promise<MigrateLocalToRemoteResult> {
  assertRegistryComplete();
  const checkpointKey = resolveCheckpointKey(input);
  const store = input.checkpointStore;
  const loadedCheckpoint = await loadOrMigrateCheckpoint(input, checkpointKey);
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
  const trackedInput: MigrateLocalToRemoteInput = {
    ...input,
    onProgress: (event: MigrationProgressEvent): void => {
      recordPhaseProgress(state, event, nowIso);
      input.onProgress?.(event);
    },
  };

  try {
    return await executeDesktopMigration({ input, trackedInput, checkpointKey, state, nowIso, warnings, isResuming, persistCheckpoint });
  } catch (error) {
    if (error instanceof LocalToRemoteMigrationError && error.code === "STORAGE_MIGRATION_REQUIRED") {
      throw error;
    }
    if (error instanceof MigrationOrchestratorError) {
      throw mapOrchestratorError(error, state, checkpointKey);
    }
    let checkpointPersistError: unknown;
    try {
      await persistCheckpoint();
    } catch (persistErr) {
      checkpointPersistError = persistErr;
      console.warn("[desktop-migration] failed persisting failure checkpoint", {
        checkpointKey,
        phase: state.phaseProgress.at(-1)?.phase ?? "unknown",
        err: persistErr,
      });
    }
    if (error instanceof LocalToRemoteMigrationError) {
      if (checkpointPersistError !== undefined) {
        throw new LocalToRemoteMigrationError(error.code, error.message, error.checkpoint, error.cause, checkpointPersistError);
      }
      throw error;
    }
    throw new LocalToRemoteMigrationError(
      "MIGRATION_STEP_FAILED",
      `Migration failed at phase ${state.phaseProgress.at(-1)?.phase ?? "unknown"}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      createSnapshotCheckpoint(state),
      error,
      checkpointPersistError,
    );
  }
}

export { LocalToRemoteMigrationError };
export {
  assertDesktopStorageWriterCurrent,
  DESKTOP_CHECKPOINT_FILENAME,
  DESKTOP_STORAGE_MIGRATION_RECORD_FILENAME,
  DESKTOP_WRITER_GENERATION_FILENAME,
  DesktopStorageMigrationError,
  runDesktopStorageMigration,
  type DesktopStorageMigrationErrorCode,
  type DesktopStorageMigrationFileSystem,
  type DesktopStorageMigrationResult,
  type DesktopStorageMigrationStageHookEvent,
  type RunDesktopStorageMigrationInput,
} from "./migration/storage-migration.ts";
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
