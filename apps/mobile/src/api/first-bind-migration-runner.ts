import { ignoreExpectedError, sha256Hex } from "@inkade/core";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import {
  isSameMigrationBindingTuple,
  openFirstBindMigrationStore,
  type FirstBindMigrationStore,
  type MigrationBlobMapRow,
  type MigrationRunRow,
} from "../storage/first-bind-migration-store.ts";
import {
  inferLocalVaultBlobEntityType,
  type LocalVaultBlobEntityType,
  type LocalVaultBlobStore,
} from "../storage/local-vault-blobs.ts";
import { resolveLocalVaultPaths, type LocalVaultId } from "../storage/local-vault-id.ts";
import {
  readLocalVaultRegistry,
  updateLocalVaultStatus,
  writeActiveSessionModeIntent,
  type FirstBindMigrationBindingTuple,
  type FirstBindMigrationCheckpoint,
  type FirstBindMigrationPhase,
} from "../storage/local-vault-registry.ts";
import type { LocalVaultStoreHandle } from "../storage/local-vault-store.ts";
import { exportLocalVaultBackupZip } from "../storage/local-vault-zip-export.ts";
import {
  abortDualSourceMigrationRuns,
  countAttemptedMapRows,
  countExpectedEntities,
  errorCodeOf,
  errorMessageOf,
  evaluatePreflightDecision,
  findCountMismatch,
  formatMigrationBlobIdempotencyKey,
  formatMigrationEntityIdempotencyKey,
  hasAbortedRunInDualSources,
  hasIrreversibleSwitchInDualSources,
  hasPastPreflightProgress,
  isAuthError,
  isIrreversibleRunState,
  isSucceededBlobMapRow,
  isSucceededEntityMapRow,
  mapEntityKey,
  normalizeActiveStage,
  persistMigrationPhase,
  sortEntitiesTopologically,
  type ActiveStage,
  type MigrationEntityCounts,
} from "./first-bind-migration-helpers.ts";

export type { FirstBindMigrationPhase, MigrationEntityCounts };

export type MigrationPreflightState =
  | "empty"
  | "pristine_seeded_only"
  | "has_user_content";

export interface MigrationPreflightResult {
  readonly state: MigrationPreflightState;
  readonly binding: FirstBindMigrationBindingTuple;
  readonly canWrite: boolean;
}

export interface FirstBindMigrationBackupStorage {
  writeBackup(relativePath: string, bytes: Uint8Array): Promise<void>;
  readBackupSha256(relativePath: string): Promise<string | null>;
}

export interface FirstBindMigrationDeps {
  readonly runId: string;
  readonly sourceVaultId: LocalVaultId;
  readonly sourceHandle: LocalVaultStoreHandle;
  readonly blobs: LocalVaultBlobStore;
  readonly migrationStore: FirstBindMigrationStore;
  readonly backupStorage?: FirstBindMigrationBackupStorage | undefined;
  readonly expectedBinding: FirstBindMigrationBindingTuple;
  readonly keepLocalOnly?: boolean | undefined;
  readonly confirmPurgePristineSeeds?: boolean | undefined;
  readonly readKey?: ((key: string) => string | null) | undefined;
  readonly writeKey?: ((key: string, value: string) => void) | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly preflight: () => Promise<MigrationPreflightResult>;
  readonly purgePristineSeeds?: (() => Promise<void>) | undefined;
  readonly uploadBlob: (input: {
    readonly idempotencyKey: string;
    readonly localBlobId: string;
    readonly sha256: string;
    readonly byteSize: number;
    readonly filename: string;
    readonly mimeType: string;
    readonly bytes: Uint8Array;
  }) => Promise<{ readonly remoteBlobId: string }>;
  readonly bindBlob?: ((input: {
    readonly localBlobId: string;
    readonly remoteBlobId: string;
    readonly entityType: LocalVaultBlobEntityType;
    readonly localEntityId: string;
    readonly remoteEntityId: string;
  }) => Promise<void>) | undefined;
  readonly commitEntity?: ((input: {
    readonly idempotencyKey: string;
    readonly entityType: string;
    readonly localId: string;
    readonly entity: StoredSyncEntity;
    readonly blobIdMap: ReadonlyMap<string, string>;
    readonly entityIdMap: ReadonlyMap<string, string>;
  }) => Promise<{ readonly remoteId: string }>) | undefined;
  readonly commitAllEntities?: ((input: {
    readonly entities: readonly StoredSyncEntity[];
    readonly blobIdMap: ReadonlyMap<string, string>;
    readonly entityIdMap: ReadonlyMap<string, string>;
  }) => Promise<{ readonly entityIdMap: Map<string, string>; readonly committedCount: number }>) | undefined;
  readonly applyDeferredLifecycle?: ((input: {
    readonly entities: readonly StoredSyncEntity[];
    readonly blobIdMap: ReadonlyMap<string, string>;
    readonly entityIdMap: ReadonlyMap<string, string>;
  }) => Promise<void>) | undefined;
  readonly readbackCounts: () => Promise<MigrationEntityCounts>;
  readonly onAtomicSwitch?: ((binding: FirstBindMigrationBindingTuple) => Promise<void>) | undefined;
}

export interface FirstBindMigrationResult {
  readonly runId: string;
  readonly sourceVaultId: LocalVaultId;
  readonly phase: FirstBindMigrationPhase;
  readonly binding: FirstBindMigrationBindingTuple | null;
  readonly backupZipPath?: string | undefined;
  readonly backupSha256?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly migratedEntities: number;
  readonly migratedBlobs: number;
  readonly keptLocalOnly?: boolean | undefined;
}

function persistPhase(
  deps: FirstBindMigrationDeps,
  state: {
    phase: FirstBindMigrationPhase;
    resumeFromPhase?: ActiveStage | undefined;
    binding: FirstBindMigrationBindingTuple | null;
    backupZipPath?: string | undefined;
    backupSha256?: string | undefined;
    nonEmptyDecision?: FirstBindMigrationCheckpoint["nonEmptyDecision"] | undefined;
    errorCode?: string | undefined;
    errorMessage?: string | undefined;
  },
): Promise<void> {
  return persistMigrationPhase({
    runId: deps.runId,
    sourceVaultId: deps.sourceVaultId,
    migrationStore: deps.migrationStore,
    expectedBinding: deps.expectedBinding,
    readKey: deps.readKey,
    writeKey: deps.writeKey,
    nowIso: deps.nowIso,
    ...state,
  });
}

function assertRegistryReadyForAtomicSwitch(
  vaultId: LocalVaultId,
  readKey?: (key: string) => string | null,
): void {
  const registry = readLocalVaultRegistry(readKey);
  if (registry.status !== "ok") {
    throw new Error(
      `Cannot complete atomic switch for vault "${vaultId}": registry is ${registry.status}`,
    );
  }
  if (!registry.value.vaults.some((entry) => entry.vaultId === vaultId)) {
    throw new Error(
      `Cannot complete atomic switch: vault "${vaultId}" not found in registry`,
    );
  }
}

async function executeAtomicSwitchForward(
  deps: FirstBindMigrationDeps,
  backupZipPath: string | undefined,
  backupSha256: string | undefined,
  migratedEntities: number,
  migratedBlobs: number,
): Promise<FirstBindMigrationResult> {
  deps.sourceHandle.setFrozen(true);
  await persistPhase(deps, {
    phase: "atomic_switch",
    resumeFromPhase: "atomic_switch",
    binding: deps.expectedBinding,
    backupZipPath,
    backupSha256,
  });
  assertRegistryReadyForAtomicSwitch(deps.sourceVaultId, deps.readKey);
  if (deps.onAtomicSwitch) {
    await deps.onAtomicSwitch(deps.expectedBinding);
  }
  assertRegistryReadyForAtomicSwitch(deps.sourceVaultId, deps.readKey);
  const nowIso = deps.nowIso ? deps.nowIso() : new Date().toISOString();
  updateLocalVaultStatus(deps.sourceVaultId, "migrated_snapshot", {
    clearActiveIfMatches: true,
    nowIso,
    readKey: deps.readKey,
    writeKey: deps.writeKey,
  });
  writeActiveSessionModeIntent("remote", deps.writeKey);
  await persistPhase(deps, {
    phase: "completed",
    binding: deps.expectedBinding,
    backupZipPath,
    backupSha256,
  });
  return {
    runId: deps.runId,
    sourceVaultId: deps.sourceVaultId,
    phase: "completed",
    binding: deps.expectedBinding,
    backupZipPath,
    backupSha256,
    migratedEntities,
    migratedBlobs,
  };
}

async function runStageBackup(
  deps: FirstBindMigrationDeps,
  existingZipPath: string | undefined,
  existingSha: string | undefined,
): Promise<{ readonly backupZipPath: string; readonly backupSha256: string }> {
  deps.sourceHandle.setFrozen(true);
  const paths = resolveLocalVaultPaths(deps.sourceVaultId);
  const backupZipPath = existingZipPath ?? `${paths.backupsDir}/${deps.runId}.zip`;
  if (existingSha && deps.backupStorage) {
    const storedSha = await deps.backupStorage.readBackupSha256(backupZipPath);
    if (storedSha === existingSha) {
      return { backupZipPath, backupSha256: existingSha };
    }
  }
  const exported = await exportLocalVaultBackupZip({
    vaultId: deps.sourceVaultId,
    stores: deps.sourceHandle.stores,
    blobs: deps.blobs,
    ...(deps.nowIso ? { nowIso: deps.nowIso() } : {}),
  });
  if (deps.backupStorage) {
    await deps.backupStorage.writeBackup(backupZipPath, exported.bytes);
  }
  return { backupZipPath, backupSha256: exported.sha256 || sha256Hex(exported.bytes) };
}

async function runStageUploadBlobs(
  deps: FirstBindMigrationDeps,
): Promise<{
  readonly blobIdMap: Map<string, string>;
  readonly uploadedCount: number;
  readonly uniqueRemoteBlobCount: number;
}> {
  const blobRecords = await deps.blobs.listBlobs();
  const blobIdMap = new Map<string, string>();
  const uploadedBySha = new Map<string, string>();

  for (const prev of await deps.migrationStore.listBlobMaps(deps.runId)) {
    if (isSucceededBlobMapRow(prev) && prev.remoteBlobId) {
      blobIdMap.set(prev.localBlobId, prev.remoteBlobId);
      uploadedBySha.set(prev.sha256, prev.remoteBlobId);
    }
  }

  for (const record of blobRecords) {
    if (blobIdMap.has(record.attachmentId)) continue;

    const dedupRemote = uploadedBySha.get(record.sha256);
    const nowIso = deps.nowIso ? deps.nowIso() : new Date().toISOString();
    if (dedupRemote) {
      blobIdMap.set(record.attachmentId, dedupRemote);
      await deps.migrationStore.upsertBlobMap({
        runId: deps.runId,
        localBlobId: record.attachmentId,
        sha256: record.sha256,
        byteSize: record.byteSize,
        remoteBlobId: dedupRemote,
        status: "uploaded",
        lastError: null,
        boundAt: null,
        updatedAt: nowIso,
      });
      continue;
    }

    const verified = await deps.blobs.readVerifiedBlob(record.attachmentId);
    const idempotencyKey = formatMigrationBlobIdempotencyKey(deps.runId, record.sha256);
    await deps.migrationStore.upsertBlobMap({
      runId: deps.runId,
      localBlobId: record.attachmentId,
      sha256: verified.record.sha256,
      byteSize: verified.record.byteSize,
      remoteBlobId: null,
      status: "in_flight",
      lastError: null,
      boundAt: null,
      updatedAt: nowIso,
    });
    const uploaded = await deps.uploadBlob({
      idempotencyKey,
      localBlobId: record.attachmentId,
      sha256: verified.record.sha256,
      byteSize: verified.record.byteSize,
      filename: verified.record.filename,
      mimeType: verified.record.mimeType,
      bytes: verified.bytes,
    });
    const uploadedAt = deps.nowIso ? deps.nowIso() : new Date().toISOString();
    blobIdMap.set(record.attachmentId, uploaded.remoteBlobId);
    uploadedBySha.set(record.sha256, uploaded.remoteBlobId);
    await deps.migrationStore.upsertBlobMap({
      runId: deps.runId,
      localBlobId: record.attachmentId,
      sha256: verified.record.sha256,
      byteSize: verified.record.byteSize,
      remoteBlobId: uploaded.remoteBlobId,
      status: "uploaded",
      lastError: null,
      boundAt: null,
      updatedAt: uploadedAt,
    });
  }

  return {
    blobIdMap,
    uploadedCount: blobIdMap.size,
    uniqueRemoteBlobCount: new Set(blobIdMap.values()).size,
  };
}

async function runStageCommitEntities(
  deps: FirstBindMigrationDeps,
  entities: readonly StoredSyncEntity[],
  blobIdMap: ReadonlyMap<string, string>,
): Promise<{ readonly entityIdMap: Map<string, string>; readonly committedCount: number }> {
  const ordered = sortEntitiesTopologically(entities);

  const entityIdMap = new Map<string, string>();
  for (const prev of await deps.migrationStore.listEntityMaps(deps.runId)) {
    if (isSucceededEntityMapRow(prev)) {
      entityIdMap.set(mapEntityKey(prev.entityType, prev.localId), prev.remoteId);
    }
  }

  if (deps.commitAllEntities) {
    return deps.commitAllEntities({ entities: ordered, blobIdMap, entityIdMap });
  }
  const commitEntity = deps.commitEntity;
  if (!commitEntity) {
    throw new Error("First-bind migration runner requires either commitAllEntities or commitEntity");
  }

  for (const entity of ordered) {
    const key = mapEntityKey(entity.entityType, entity.entityId);
    if (entityIdMap.has(key)) continue;

    const idempotencyKey = formatMigrationEntityIdempotencyKey(
      deps.runId,
      entity.entityType,
      entity.entityId,
    );
    await deps.migrationStore.upsertEntityMap({
      runId: deps.runId,
      entityType: entity.entityType,
      localId: entity.entityId,
      remoteId: "",
      idempotencyKey,
      status: "in_flight",
    });
    const committed = await commitEntity({
      idempotencyKey,
      entityType: entity.entityType,
      localId: entity.entityId,
      entity,
      blobIdMap,
      entityIdMap,
    });
    entityIdMap.set(key, committed.remoteId);
    await deps.migrationStore.upsertEntityMap({
      runId: deps.runId,
      entityType: entity.entityType,
      localId: entity.entityId,
      remoteId: committed.remoteId,
      idempotencyKey,
      status: "committed",
    });
  }

  return { entityIdMap, committedCount: entityIdMap.size };
}

async function runStageBindBlobs(
  deps: FirstBindMigrationDeps,
  blobIdMap: ReadonlyMap<string, string>,
  entityIdMap: ReadonlyMap<string, string>,
): Promise<void> {
  if (!deps.bindBlob) return;
  const [blobRecords, persistedMaps] = await Promise.all([
    deps.blobs.listBlobs(),
    deps.migrationStore.listBlobMaps(deps.runId),
  ]);
  const mapByLocalId = new Map<string, MigrationBlobMapRow>();
  for (const row of persistedMaps) {
    mapByLocalId.set(row.localBlobId, row);
  }
  for (const record of blobRecords) {
    if (!record.documentId) continue;
    const entityType = inferLocalVaultBlobEntityType(record.entityType, record.documentId);
    if (!entityType) continue;
    const prev = mapByLocalId.get(record.attachmentId);
    if (prev?.status === "bound" && prev.remoteBlobId) continue;
    const remoteBlobId = blobIdMap.get(record.attachmentId);
    if (!remoteBlobId) {
      throw new Error(`Missing remote blob mapping for local blob "${record.attachmentId}"`);
    }
    const remoteEntityId = entityIdMap.get(mapEntityKey(entityType, record.documentId));
    if (!remoteEntityId) {
      throw new Error(
        `Missing remote ${entityType} mapping for local ${entityType} "${record.documentId}"`,
      );
    }
    await deps.bindBlob({
      localBlobId: record.attachmentId,
      remoteBlobId,
      entityType,
      localEntityId: record.documentId,
      remoteEntityId,
    });
    const boundAt = deps.nowIso ? deps.nowIso() : new Date().toISOString();
    const boundRow: MigrationBlobMapRow = {
      runId: deps.runId,
      localBlobId: record.attachmentId,
      sha256: prev?.sha256 ?? record.sha256,
      byteSize: prev?.byteSize ?? record.byteSize,
      remoteBlobId,
      status: "bound",
      lastError: null,
      boundAt,
      updatedAt: boundAt,
    };
    await deps.migrationStore.upsertBlobMap(boundRow);
    mapByLocalId.set(record.attachmentId, boundRow);
  }
}

async function checkPriorRunsPrecondition(
  deps: FirstBindMigrationDeps,
  existingRun: MigrationRunRow | null,
  migratedEntities: number,
  migratedBlobs: number,
): Promise<FirstBindMigrationResult | null> {
  if (existingRun && !isSameMigrationBindingTuple(existingRun.binding, deps.expectedBinding)) {
    const preservedResume = normalizeActiveStage(existingRun.resumeFromPhase);
    await persistPhase(deps, {
      phase: "blocked_auth",
      resumeFromPhase: preservedResume,
      binding: existingRun.binding,
      backupZipPath: existingRun.backupZipPath ?? undefined,
      backupSha256: existingRun.backupSha256 ?? undefined,
      errorCode: "BINDING_TUPLE_MISMATCH",
      errorMessage: "Target account/workspace does not match the previous migration run",
    });
    return {
      runId: deps.runId,
      sourceVaultId: deps.sourceVaultId,
      phase: "blocked_auth",
      binding: existingRun.binding,
      backupZipPath: existingRun.backupZipPath ?? undefined,
      backupSha256: existingRun.backupSha256 ?? undefined,
      errorCode: "BINDING_TUPLE_MISMATCH",
      errorMessage: "Target account/workspace does not match the previous migration run",
      migratedEntities,
      migratedBlobs,
    };
  }

  const allRuns = await deps.migrationStore.listRuns();
  for (const row of allRuns) {
    if (row.sourceVaultId !== deps.sourceVaultId || row.runId === deps.runId) continue;
    if (isIrreversibleRunState(row.phase, row.resumeFromPhase)) {
      return {
        runId: deps.runId,
        sourceVaultId: deps.sourceVaultId,
        phase: "blocked_auth",
        binding: row.binding,
        errorCode: "VAULT_ALREADY_MIGRATED",
        errorMessage: "Source vault has already entered atomic_switch or completed migration",
        migratedEntities,
        migratedBlobs,
      };
    }
    if (row.phase !== "aborted" && !isSameMigrationBindingTuple(row.binding, deps.expectedBinding)) {
      return {
        runId: deps.runId,
        sourceVaultId: deps.sourceVaultId,
        phase: "blocked_auth",
        binding: row.binding,
        errorCode: "BINDING_TUPLE_MISMATCH",
        errorMessage: "Another unfinished migration run targets a different account/workspace",
        migratedEntities,
        migratedBlobs,
      };
    }
  }
  return null;
}

async function runPreflightGate(
  deps: FirstBindMigrationDeps,
  existingRun: MigrationRunRow | null,
  resumingCommittedRun: boolean,
  backupZipPath: string | undefined,
  backupSha256: string | undefined,
  migratedEntities: number,
  migratedBlobs: number,
): Promise<
  | { readonly blocked: true; readonly result: FirstBindMigrationResult }
  | { readonly blocked: false; readonly preflight: MigrationPreflightResult }
> {
  if (!resumingCommittedRun) {
    await persistPhase(deps, {
      phase: "preflight",
      resumeFromPhase: "preflight",
      binding: deps.expectedBinding,
      backupZipPath,
      backupSha256,
    });
  }
  const preflight = await deps.preflight();
  const decision = evaluatePreflightDecision({
    preflightState: preflight.state,
    preflightBinding: preflight.binding,
    expectedBinding: deps.expectedBinding,
    canWrite: preflight.canWrite,
    resumingCommittedRun,
    existingResumeFromPhase: existingRun?.resumeFromPhase,
    confirmPurgePristineSeeds: deps.confirmPurgePristineSeeds,
  });
  if ("phase" in decision) {
    const preservedBinding = existingRun?.binding ?? deps.expectedBinding;
    await persistPhase(deps, {
      phase: decision.phase,
      resumeFromPhase: decision.resumeFromPhase,
      binding: preservedBinding,
      backupZipPath,
      backupSha256,
      errorCode: decision.errorCode,
      errorMessage: decision.errorMessage,
    });
    return {
      blocked: true,
      result: {
        runId: deps.runId,
        sourceVaultId: deps.sourceVaultId,
        phase: decision.phase,
        binding: preservedBinding,
        errorCode: decision.errorCode,
        errorMessage: decision.errorMessage,
        migratedEntities,
        migratedBlobs,
      },
    };
  }
  if (decision.shouldPurgePristineSeeds && deps.purgePristineSeeds) {
    await deps.purgePristineSeeds();
  }
  return { blocked: false, preflight };
}

async function executeMigrationPipeline(
  deps: FirstBindMigrationDeps,
): Promise<FirstBindMigrationResult> {
  const existingRun = await deps.migrationStore.getRun(deps.runId);
  const existingBlobMaps = await deps.migrationStore.listBlobMaps(deps.runId);
  const existingEntityMaps = await deps.migrationStore.listEntityMaps(deps.runId);
  let migratedBlobs = existingBlobMaps.filter(isSucceededBlobMapRow).length;
  let migratedEntities = existingEntityMaps.filter(isSucceededEntityMapRow).length;
  const attemptedMaps = countAttemptedMapRows(existingBlobMaps, existingEntityMaps);

  const preconditionBlocked = await checkPriorRunsPrecondition(
    deps,
    existingRun,
    migratedEntities,
    migratedBlobs,
  );
  if (preconditionBlocked) return preconditionBlocked;

  // Forward recovery after atomic_switch never rolls back into dual-write.
  if (existingRun?.phase === "atomic_switch" || existingRun?.resumeFromPhase === "atomic_switch") {
    return await runAtomicSwitchSafely(
      deps,
      existingRun.backupZipPath ?? undefined,
      existingRun.backupSha256 ?? undefined,
      migratedEntities,
      migratedBlobs,
    );
  }
  if (existingRun?.phase === "completed") {
    return {
      runId: deps.runId,
      sourceVaultId: deps.sourceVaultId,
      phase: "completed",
      binding: existingRun.binding,
      backupZipPath: existingRun.backupZipPath ?? undefined,
      backupSha256: existingRun.backupSha256 ?? undefined,
      migratedEntities,
      migratedBlobs,
    };
  }
  if (hasAbortedRunInDualSources(deps.runId, deps.sourceVaultId, existingRun, deps.readKey)) {
    return {
      runId: deps.runId,
      sourceVaultId: deps.sourceVaultId,
      phase: "aborted",
      binding: existingRun?.binding ?? deps.expectedBinding,
      backupZipPath: existingRun?.backupZipPath ?? undefined,
      backupSha256: existingRun?.backupSha256 ?? undefined,
      errorCode: "RUN_ABORTED_START_NEW_RUN",
      errorMessage:
        "Migration run was aborted; start a new run with a fresh runId to re-run preflight",
      migratedEntities,
      migratedBlobs,
    };
  }

  const resumingCommittedRun = hasPastPreflightProgress(
    existingRun,
    attemptedMaps.blobCount,
    attemptedMaps.entityCount,
  );
  let currentStage: ActiveStage = "preflight";
  let backupZipPath = existingRun?.backupZipPath ?? undefined;
  let backupSha256 = existingRun?.backupSha256 ?? undefined;

  try {
    const gate = await runPreflightGate(
      deps,
      existingRun,
      resumingCommittedRun,
      backupZipPath,
      backupSha256,
      migratedEntities,
      migratedBlobs,
    );
    if (gate.blocked) return gate.result;
    const { preflight } = gate;

    // Stage 2: local_backup
    currentStage = "local_backup";
    await persistPhase(deps, {
      phase: "local_backup",
      resumeFromPhase: "local_backup",
      binding: preflight.binding,
      backupZipPath,
      backupSha256,
    });
    const backup = await runStageBackup(deps, backupZipPath, backupSha256);
    backupZipPath = backup.backupZipPath;
    backupSha256 = backup.backupSha256;

    // Stage 3: upload_blobs
    currentStage = "upload_blobs";
    await persistPhase(deps, {
      phase: "upload_blobs",
      resumeFromPhase: "upload_blobs",
      binding: preflight.binding,
      backupZipPath,
      backupSha256,
    });
    const blobResult = await runStageUploadBlobs(deps);
    migratedBlobs = blobResult.uploadedCount;

    // Stage 4: commit_entities (+ explicit document attachment bindings)
    currentStage = "commit_entities";
    await persistPhase(deps, {
      phase: "commit_entities",
      resumeFromPhase: "commit_entities",
      binding: preflight.binding,
      backupZipPath,
      backupSha256,
    });
    const allEntities = await deps.sourceHandle.stores.replicaStore.listAllEntities();
    const entityResult = await runStageCommitEntities(deps, allEntities, blobResult.blobIdMap);
    migratedEntities = entityResult.committedCount;
    await runStageBindBlobs(deps, blobResult.blobIdMap, entityResult.entityIdMap);
    if (deps.applyDeferredLifecycle) {
      await deps.applyDeferredLifecycle({
        entities: allEntities,
        blobIdMap: blobResult.blobIdMap,
        entityIdMap: entityResult.entityIdMap,
      });
    }

    // Stage 5: verify_readback
    currentStage = "verify_readback";
    await persistPhase(deps, {
      phase: "verify_readback",
      resumeFromPhase: "verify_readback",
      binding: preflight.binding,
      backupZipPath,
      backupSha256,
    });
    const expectedCounts = countExpectedEntities(allEntities, blobResult.uniqueRemoteBlobCount);
    const actualCounts = await deps.readbackCounts();
    const mismatch = findCountMismatch(expectedCounts, actualCounts);
    if (mismatch) {
      await persistPhase(deps, {
        phase: "paused_retryable",
        resumeFromPhase: "verify_readback",
        binding: preflight.binding,
        backupZipPath,
        backupSha256,
        errorCode: "READBACK_MISMATCH",
        errorMessage: mismatch,
      });
      return {
        runId: deps.runId,
        sourceVaultId: deps.sourceVaultId,
        phase: "paused_retryable",
        binding: preflight.binding,
        backupZipPath,
        backupSha256,
        errorCode: "READBACK_MISMATCH",
        errorMessage: mismatch,
        migratedEntities,
        migratedBlobs,
      };
    }

    // Stage 6: atomic_switch -> completed (irreversible forward-only boundary)
    currentStage = "atomic_switch";
    return await runAtomicSwitchSafely(
      deps,
      backupZipPath,
      backupSha256,
      migratedEntities,
      migratedBlobs,
    );
  } catch (err) {
    try {
      const [latestBlobs, latestEntities] = await Promise.all([
        deps.migrationStore.listBlobMaps(deps.runId),
        deps.migrationStore.listEntityMaps(deps.runId),
      ]);
      migratedBlobs = latestBlobs.filter(isSucceededBlobMapRow).length;
      migratedEntities = latestEntities.filter(isSucceededEntityMapRow).length;
    } catch (refreshErr) {
      ignoreExpectedError(refreshErr, "storage_unavailable");
    }
    const authFailure = isAuthError(err);
    let nextPhase: FirstBindMigrationPhase = "paused_retryable";
    if (currentStage === "atomic_switch") nextPhase = "atomic_switch";
    else if (authFailure) nextPhase = "blocked_auth";

    const existingResumeStage = normalizeActiveStage(existingRun?.resumeFromPhase);
    const persistedResumeStage: ActiveStage =
      currentStage === "preflight" &&
      existingResumeStage !== undefined &&
      existingResumeStage !== "preflight"
        ? existingResumeStage
        : currentStage;
    const errCode = authFailure
      ? errorCodeOf(err, "AUTH_BLOCKED")
      : errorCodeOf(err, "MIGRATION_STEP_FAILED");
    const errMsg = errorMessageOf(err);
    await persistPhase(deps, {
      phase: nextPhase,
      resumeFromPhase: persistedResumeStage,
      binding: deps.expectedBinding,
      backupZipPath,
      backupSha256,
      errorCode: errCode,
      errorMessage: errMsg,
    });
    return {
      runId: deps.runId,
      sourceVaultId: deps.sourceVaultId,
      phase: nextPhase,
      binding: deps.expectedBinding,
      backupZipPath,
      backupSha256,
      errorCode: errCode,
      errorMessage: errMsg,
      migratedEntities,
      migratedBlobs,
    };
  }
}

async function runAtomicSwitchSafely(
  deps: FirstBindMigrationDeps,
  backupZipPath: string | undefined,
  backupSha256: string | undefined,
  migratedEntities: number,
  migratedBlobs: number,
): Promise<FirstBindMigrationResult> {
  try {
    return await executeAtomicSwitchForward(
      deps,
      backupZipPath,
      backupSha256,
      migratedEntities,
      migratedBlobs,
    );
  } catch (err) {
    const errCode = errorCodeOf(err, "ATOMIC_SWITCH_RETRYABLE");
    const errMsg = errorMessageOf(err);
    // Once atomic_switch has started, NEVER downgrade phase or unfreeze source vault.
    await persistPhase(deps, {
      phase: "atomic_switch",
      resumeFromPhase: "atomic_switch",
      binding: deps.expectedBinding,
      backupZipPath,
      backupSha256,
      errorCode: errCode,
      errorMessage: errMsg,
    });
    return {
      runId: deps.runId,
      sourceVaultId: deps.sourceVaultId,
      phase: "atomic_switch",
      binding: deps.expectedBinding,
      backupZipPath,
      backupSha256,
      errorCode: errCode,
      errorMessage: errMsg,
      migratedEntities,
      migratedBlobs,
    };
  }
}

/**
 * Starts the 6-phase first-bind migration transaction from a standalone local vault.
 * When `deps.keepLocalOnly === true`, makes zero remote requests, unfreezes the source
 * vault (provided `atomic_switch` has not started), and leaves the vault active locally.
 */
export async function runFirstBindMigration(
  deps: FirstBindMigrationDeps,
): Promise<FirstBindMigrationResult> {
  if (deps.keepLocalOnly) {
    const irreversible = await hasIrreversibleSwitchInDualSources(
      deps.sourceVaultId,
      deps.migrationStore,
      deps.readKey,
    );
    if (irreversible) {
      throw new Error("Cannot keep local only after atomic_switch has started");
    }
    await abortDualSourceMigrationRuns({
      vaultId: deps.sourceVaultId,
      store: deps.migrationStore,
      errorCode: "KEPT_LOCAL_ONLY",
      errorMessage: "User chose to keep local vault without uploading",
      readKey: deps.readKey,
      writeKey: deps.writeKey,
      nowIso: deps.nowIso,
    });
    writeActiveSessionModeIntent("local_only", deps.writeKey);
    deps.sourceHandle.setFrozen(false);
    return {
      runId: deps.runId,
      sourceVaultId: deps.sourceVaultId,
      phase: "aborted",
      binding: null,
      migratedEntities: 0,
      migratedBlobs: 0,
      keptLocalOnly: true,
    };
  }
  return executeMigrationPipeline(deps);
}

/**
 * Resumes an interrupted or retryable first-bind migration using the persisted
 * companion SQLite mapping tables and binding tuple verification.
 */
export async function resumeFirstBindMigration(
  deps: FirstBindMigrationDeps,
): Promise<FirstBindMigrationResult> {
  return executeMigrationPipeline(deps);
}

/**
 * Cancels an in-progress first-bind migration before `atomic_switch` and unfreezes
 * the source local vault so the user can continue working locally.
 * Writes companion SQLite FIRST then KV checkpoint for dual-source fail-closed consistency.
 */
export interface CancelFirstBindMigrationOptions {
  readonly sourceHandle?: LocalVaultStoreHandle | undefined;
  readonly migrationStore?: FirstBindMigrationStore | undefined;
  readonly readKey?: ((key: string) => string | null) | undefined;
  readonly writeKey?: ((key: string, value: string) => void) | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly persistLocalOnlyIntent?: boolean | undefined;
}

/**
 * Cancels an in-progress first-bind migration before `atomic_switch` and unfreezes
 * the source local vault ONLY after dual-source persistence succeeds.
 * Writes companion SQLite FIRST then KV checkpoint for dual-source fail-closed consistency.
 */
export async function cancelFirstBindMigration(
  vaultId: LocalVaultId,
  options?: CancelFirstBindMigrationOptions,
): Promise<void> {
  const ownedStore = options?.migrationStore ? null : await openFirstBindMigrationStore(vaultId);
  const store = options?.migrationStore ?? ownedStore;
  try {
    const irreversible = await hasIrreversibleSwitchInDualSources(vaultId, store, options?.readKey);
    if (irreversible) {
      throw new Error("Cannot cancel migration after atomic_switch has started");
    }
    await abortDualSourceMigrationRuns({
      vaultId,
      store,
      errorCode: options?.errorCode ?? "USER_CANCELLED",
      errorMessage: options?.errorMessage ?? "Migration cancelled by user before atomic_switch",
      readKey: options?.readKey,
      writeKey: options?.writeKey,
      nowIso: options?.nowIso,
    });
    if (options?.persistLocalOnlyIntent) {
      writeActiveSessionModeIntent("local_only", options.writeKey);
    }
    options?.sourceHandle?.setFrozen(false);
  } finally {
    await ownedStore?.close();
  }
}

/**
 * Aborts any pre-switch migration runs for `vaultId`, persists `local_only` mode intent,
 * and unfreezes the source vault handle only after persistence succeeds.
 */
export function keepLocalVaultLocalOnly(
  vaultId: LocalVaultId,
  options?: Omit<CancelFirstBindMigrationOptions, "errorCode" | "errorMessage" | "persistLocalOnlyIntent">,
): Promise<void> {
  return cancelFirstBindMigration(vaultId, {
    ...options,
    errorCode: "KEPT_LOCAL_ONLY",
    errorMessage: "User chose to keep local vault without uploading",
    persistLocalOnlyIntent: true,
  });
}
