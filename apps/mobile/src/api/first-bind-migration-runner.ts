import { CORE_ENTITY_TYPES, sha256Hex } from "@inkade/core";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import {
  isSameMigrationBindingTuple,
  openFirstBindMigrationStore,
  type FirstBindMigrationStore,
  type MigrationRunRow,
} from "../storage/first-bind-migration-store.ts";
import type { LocalVaultBlobStore } from "../storage/local-vault-blobs.ts";
import { resolveLocalVaultPaths, type LocalVaultId } from "../storage/local-vault-id.ts";
import {
  readFirstBindMigrationCheckpoint,
  readLocalVaultRegistry,
  updateLocalVaultStatus,
  writeActiveSessionModeIntent,
  writeFirstBindMigrationCheckpoint,
  type FirstBindMigrationBindingTuple,
  type FirstBindMigrationCheckpoint,
  type FirstBindMigrationPhase,
} from "../storage/local-vault-registry.ts";
import type { LocalVaultStoreHandle } from "../storage/local-vault-store.ts";
import { exportLocalVaultBackupZip } from "../storage/local-vault-zip-export.ts";

export type { FirstBindMigrationPhase };

export type MigrationPreflightState =
  | "empty"
  | "pristine_seeded_only"
  | "has_user_content";

export interface MigrationPreflightResult {
  readonly state: MigrationPreflightState;
  readonly binding: FirstBindMigrationBindingTuple;
  readonly canWrite: boolean;
}

export interface MigrationEntityCounts {
  readonly spaces: number;
  readonly documents: number;
  readonly outlineNodes: number;
  readonly projects: number;
  readonly tasks: number;
  readonly links: number;
  readonly blobs: number;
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
  readonly commitEntity: (input: {
    readonly idempotencyKey: string;
    readonly entityType: string;
    readonly localId: string;
    readonly entity: StoredSyncEntity;
    readonly blobIdMap: ReadonlyMap<string, string>;
    readonly entityIdMap: ReadonlyMap<string, string>;
  }) => Promise<{ readonly remoteId: string }>;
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

type ActiveStage =
  | "preflight"
  | "local_backup"
  | "upload_blobs"
  | "commit_entities"
  | "verify_readback"
  | "atomic_switch";

const TOPOLOGICAL_ORDER_RANK: Readonly<Record<string, number>> = {
  [CORE_ENTITY_TYPES.byKey.Space]: 0,
  [CORE_ENTITY_TYPES.byKey.Document]: 1,
  [CORE_ENTITY_TYPES.byKey.OutlineNode]: 2,
  [CORE_ENTITY_TYPES.byKey.Project]: 3,
  [CORE_ENTITY_TYPES.byKey.Task]: 4,
  [CORE_ENTITY_TYPES.byKey.EntityLink]: 6,
};

function getEntityTopoRank(entityType: string): number {
  const rank = TOPOLOGICAL_ORDER_RANK[entityType];
  if (rank !== undefined) return rank;
  return entityType.startsWith("custom:") ? 5 : 7;
}

function isAuthError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = "status" in err ? (err as { readonly status?: unknown }).status : undefined;
  const code = "code" in err ? String((err as { readonly code?: unknown }).code) : "";
  return status === 401 || status === 403 || code === "UNAUTHORIZED" || code === "FORBIDDEN";
}

function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorCodeOf(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "code" in err) {
    const raw = (err as { readonly code?: unknown }).code;
    if (typeof raw === "string" && raw.trim().length > 0) return raw;
  }
  return fallback;
}

function mapEntityKey(entityType: string, localId: string): string {
  return `${entityType}:${localId}`;
}

function countExpectedEntities(
  entities: readonly StoredSyncEntity[],
  blobCount: number,
): MigrationEntityCounts {
  let spaces = 0;
  let documents = 0;
  let outlineNodes = 0;
  let projects = 0;
  let tasks = 0;
  let links = 0;
  for (const e of entities) {
    if (e.entityType === CORE_ENTITY_TYPES.byKey.Space) spaces += 1;
    else if (e.entityType === CORE_ENTITY_TYPES.byKey.Document) documents += 1;
    else if (e.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) outlineNodes += 1;
    else if (e.entityType === CORE_ENTITY_TYPES.byKey.Project) projects += 1;
    else if (e.entityType === CORE_ENTITY_TYPES.byKey.Task) tasks += 1;
    else if (e.entityType === CORE_ENTITY_TYPES.byKey.EntityLink) links += 1;
  }
  return { spaces, documents, outlineNodes, projects, tasks, links, blobs: blobCount };
}

function findCountMismatch(
  expected: MigrationEntityCounts,
  actual: MigrationEntityCounts,
): string | null {
  const keys: readonly (keyof MigrationEntityCounts)[] = [
    "spaces",
    "documents",
    "outlineNodes",
    "projects",
    "tasks",
    "links",
    "blobs",
  ];
  for (const key of keys) {
    if (actual[key] < expected[key]) {
      return `${key}: expected >= ${expected[key]}, read back ${actual[key]}`;
    }
  }
  return null;
}

async function persistPhase(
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
  const updatedAt = deps.nowIso ? deps.nowIso() : new Date().toISOString();
  const bindingForRow = state.binding ?? deps.expectedBinding;
  await deps.migrationStore.upsertRun({
    runId: deps.runId,
    sourceVaultId: deps.sourceVaultId,
    binding: bindingForRow,
    phase: state.phase,
    resumeFromPhase: state.resumeFromPhase ?? null,
    backupZipPath: state.backupZipPath ?? null,
    backupSha256: state.backupSha256 ?? null,
    nonEmptyDecision: state.nonEmptyDecision ?? null,
    errorCode: state.errorCode ?? null,
    errorMessage: state.errorMessage ?? null,
    updatedAt,
  });
  writeFirstBindMigrationCheckpoint(
    {
      version: 1,
      runId: deps.runId,
      sourceVaultId: deps.sourceVaultId,
      phase: state.phase,
      ...(state.resumeFromPhase ? { resumeFromPhase: state.resumeFromPhase } : {}),
      binding: state.binding,
      ...(state.backupZipPath ? { backupZipPath: state.backupZipPath } : {}),
      ...(state.backupSha256 ? { backupSha256: state.backupSha256 } : {}),
      ...(state.nonEmptyDecision ? { nonEmptyDecision: state.nonEmptyDecision } : {}),
      ...(state.errorCode ? { errorCode: state.errorCode } : {}),
      ...(state.errorMessage ? { errorMessage: state.errorMessage } : {}),
      updatedAt,
    },
    deps.writeKey,
    deps.readKey,
  );
}

function isIrreversibleRunState(
  phase: FirstBindMigrationPhase | null | undefined,
  resumeFromPhase?: string | null,
): boolean {
  return (
    phase === "atomic_switch" ||
    phase === "completed" ||
    resumeFromPhase === "atomic_switch"
  );
}

function hasPastPreflightProgress(
  existingRun: MigrationRunRow | null,
  blobMapCount: number,
  entityMapCount: number,
): boolean {
  if (blobMapCount > 0 || entityMapCount > 0) return true;
  if (!existingRun) return false;
  const stage = existingRun.resumeFromPhase ?? existingRun.phase;
  return (
    stage === "local_backup" ||
    stage === "upload_blobs" ||
    stage === "commit_entities" ||
    stage === "verify_readback" ||
    stage === "atomic_switch"
  );
}

async function hasIrreversibleSwitchInDualSources(
  vaultId: LocalVaultId,
  store: FirstBindMigrationStore | null,
  readKey?: (key: string) => string | null,
): Promise<boolean> {
  const checkpoint = readFirstBindMigrationCheckpoint(readKey);
  if (
    checkpoint.status === "ok" &&
    checkpoint.value.sourceVaultId === vaultId &&
    isIrreversibleRunState(checkpoint.value.phase, checkpoint.value.resumeFromPhase)
  ) {
    return true;
  }
  if (!store) return false;
  const runs = await store.listRuns();
  return runs.some(
    (row) =>
      row.sourceVaultId === vaultId && isIrreversibleRunState(row.phase, row.resumeFromPhase),
  );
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
  if (deps.onAtomicSwitch) {
    await deps.onAtomicSwitch(deps.expectedBinding);
  }
  const nowIso = deps.nowIso ? deps.nowIso() : new Date().toISOString();
  const registry = readLocalVaultRegistry(deps.readKey);
  if (
    registry.status === "ok" &&
    registry.value.vaults.some((entry) => entry.vaultId === deps.sourceVaultId)
  ) {
    updateLocalVaultStatus(deps.sourceVaultId, "migrated_snapshot", {
      clearActiveIfMatches: true,
      nowIso,
      readKey: deps.readKey,
      writeKey: deps.writeKey,
    });
  }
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
    if (prev.status === "uploaded" && prev.remoteBlobId) {
      blobIdMap.set(prev.localBlobId, prev.remoteBlobId);
      uploadedBySha.set(prev.sha256, prev.remoteBlobId);
    }
  }

  for (const record of blobRecords) {
    const alreadyMapped = blobIdMap.get(record.attachmentId);
    if (alreadyMapped) continue;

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
        updatedAt: nowIso,
      });
      continue;
    }

    const verified = await deps.blobs.readVerifiedBlob(record.attachmentId);
    const idempotencyKey = `mig:${deps.runId}:blob:${record.sha256}`;
    const uploaded = await deps.uploadBlob({
      idempotencyKey,
      localBlobId: record.attachmentId,
      sha256: verified.record.sha256,
      byteSize: verified.record.byteSize,
      filename: verified.record.filename,
      mimeType: verified.record.mimeType,
      bytes: verified.bytes,
    });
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
      updatedAt: nowIso,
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
  const ordered = [...entities].sort((a, b) => {
    const rankDiff = getEntityTopoRank(a.entityType) - getEntityTopoRank(b.entityType);
    if (rankDiff !== 0) return rankDiff;
    return a.entityId.localeCompare(b.entityId);
  });

  const entityIdMap = new Map<string, string>();
  for (const prev of await deps.migrationStore.listEntityMaps(deps.runId)) {
    if (prev.status === "committed") {
      entityIdMap.set(mapEntityKey(prev.entityType, prev.localId), prev.remoteId);
    }
  }

  for (const entity of ordered) {
    const key = mapEntityKey(entity.entityType, entity.entityId);
    if (entityIdMap.has(key)) continue;

    const idempotencyKey = `mig:${deps.runId}:${entity.entityType}:${entity.entityId}`;
    const committed = await deps.commitEntity({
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

async function checkPriorRunsPrecondition(
  deps: FirstBindMigrationDeps,
  existingRun: MigrationRunRow | null,
  migratedEntities: number,
  migratedBlobs: number,
): Promise<FirstBindMigrationResult | null> {
  if (existingRun && !isSameMigrationBindingTuple(existingRun.binding, deps.expectedBinding)) {
    await persistPhase(deps, {
      phase: "blocked_auth",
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

async function executeMigrationPipeline(
  deps: FirstBindMigrationDeps,
): Promise<FirstBindMigrationResult> {
  const existingRun = await deps.migrationStore.getRun(deps.runId);
  const existingBlobMaps = await deps.migrationStore.listBlobMaps(deps.runId);
  const existingEntityMaps = await deps.migrationStore.listEntityMaps(deps.runId);
  let migratedBlobs = existingBlobMaps.length;
  let migratedEntities = existingEntityMaps.length;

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

  const resumingCommittedRun = hasPastPreflightProgress(
    existingRun,
    migratedBlobs,
    migratedEntities,
  );
  let currentStage: ActiveStage = "preflight";
  let backupZipPath = existingRun?.backupZipPath ?? undefined;
  let backupSha256 = existingRun?.backupSha256 ?? undefined;

  try {
    // Stage 1: preflight (resumed runs re-verify auth + binding tuple but skip has_user_content block)
    currentStage = "preflight";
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
    if (!preflight.canWrite) {
      await persistPhase(deps, {
        phase: "blocked_auth",
        resumeFromPhase: resumingCommittedRun
          ? ((existingRun?.resumeFromPhase as ActiveStage | null) ?? "commit_entities")
          : "preflight",
        binding: preflight.binding,
        backupZipPath,
        backupSha256,
        errorCode: "FORBIDDEN",
        errorMessage: "Target account lacks write permission",
      });
      return {
        runId: deps.runId,
        sourceVaultId: deps.sourceVaultId,
        phase: "blocked_auth",
        binding: preflight.binding,
        errorCode: "FORBIDDEN",
        errorMessage: "Target account lacks write permission",
        migratedEntities,
        migratedBlobs,
      };
    }
    if (!isSameMigrationBindingTuple(preflight.binding, deps.expectedBinding)) {
      await persistPhase(deps, {
        phase: "blocked_auth",
        resumeFromPhase: resumingCommittedRun
          ? ((existingRun?.resumeFromPhase as ActiveStage | null) ?? "commit_entities")
          : "preflight",
        binding: preflight.binding,
        backupZipPath,
        backupSha256,
        errorCode: "BINDING_TUPLE_MISMATCH",
        errorMessage: "Preflight binding tuple does not match expected target account",
      });
      return {
        runId: deps.runId,
        sourceVaultId: deps.sourceVaultId,
        phase: "blocked_auth",
        binding: preflight.binding,
        errorCode: "BINDING_TUPLE_MISMATCH",
        errorMessage: "Preflight binding tuple does not match expected target account",
        migratedEntities,
        migratedBlobs,
      };
    }
    if (!resumingCommittedRun && preflight.state === "has_user_content") {
      await persistPhase(deps, {
        phase: "blocked_non_empty",
        resumeFromPhase: "preflight",
        binding: preflight.binding,
        errorCode: "TARGET_NON_EMPTY",
        errorMessage: "Target workspace already contains user content; refusing automatic merge",
      });
      return {
        runId: deps.runId,
        sourceVaultId: deps.sourceVaultId,
        phase: "blocked_non_empty",
        binding: preflight.binding,
        errorCode: "TARGET_NON_EMPTY",
        errorMessage: "Target workspace already contains user content; refusing automatic merge",
        migratedEntities,
        migratedBlobs,
      };
    }
    if (
      !resumingCommittedRun &&
      preflight.state === "pristine_seeded_only" &&
      deps.confirmPurgePristineSeeds &&
      deps.purgePristineSeeds
    ) {
      await deps.purgePristineSeeds();
    }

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

    // Stage 4: commit_entities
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

    // Stage 5: verify_readback (deduplicated remote blob count matches content-addressed uploads)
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
    const authFailure = isAuthError(err);
    let nextPhase: FirstBindMigrationPhase = "paused_retryable";
    if (currentStage === "atomic_switch") {
      nextPhase = "atomic_switch";
    } else if (authFailure) {
      nextPhase = "blocked_auth";
    }
    const errCode = authFailure
      ? errorCodeOf(err, "AUTH_BLOCKED")
      : errorCodeOf(err, "MIGRATION_STEP_FAILED");
    const errMsg = errorMessageOf(err);
    await persistPhase(deps, {
      phase: nextPhase,
      resumeFromPhase: currentStage,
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
    deps.sourceHandle.setFrozen(false);
    const nowIso = deps.nowIso ? deps.nowIso() : new Date().toISOString();
    const runs = await deps.migrationStore.listRuns();
    for (const row of runs) {
      if (row.sourceVaultId === deps.sourceVaultId && row.phase !== "aborted" && row.phase !== "completed") {
        await deps.migrationStore.upsertRun({
          ...row,
          phase: "aborted",
          errorCode: "KEPT_LOCAL_ONLY",
          errorMessage: "User chose to keep local vault without uploading",
          updatedAt: nowIso,
        });
      }
    }
    const cp = readFirstBindMigrationCheckpoint(deps.readKey);
    if (cp.status === "ok" && cp.value.sourceVaultId === deps.sourceVaultId) {
      writeFirstBindMigrationCheckpoint(
        {
          ...cp.value,
          phase: "aborted",
          errorCode: "KEPT_LOCAL_ONLY",
          errorMessage: "User chose to keep local vault without uploading",
          updatedAt: nowIso,
        },
        deps.writeKey,
        deps.readKey,
      );
    }
    writeActiveSessionModeIntent("local_only", deps.writeKey);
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
 * Fail-closed against both the KV checkpoint AND the companion migration SQLite DB.
 */
export async function cancelFirstBindMigration(
  vaultId: LocalVaultId,
  options?: {
    readonly sourceHandle?: LocalVaultStoreHandle | undefined;
    readonly migrationStore?: FirstBindMigrationStore | undefined;
    readonly readKey?: ((key: string) => string | null) | undefined;
    readonly writeKey?: ((key: string, value: string) => void) | undefined;
    readonly nowIso?: (() => string) | undefined;
  },
): Promise<void> {
  const ownedStore = options?.migrationStore ? null : await openFirstBindMigrationStore(vaultId);
  const store = options?.migrationStore ?? ownedStore;
  try {
    const irreversible = await hasIrreversibleSwitchInDualSources(vaultId, store, options?.readKey);
    if (irreversible) {
      throw new Error("Cannot cancel migration after atomic_switch has started");
    }
    options?.sourceHandle?.setFrozen(false);
    const nowIso = options?.nowIso ? options.nowIso() : new Date().toISOString();
    const checkpoint = readFirstBindMigrationCheckpoint(options?.readKey);
    if (checkpoint.status === "ok" && checkpoint.value.sourceVaultId === vaultId) {
      writeFirstBindMigrationCheckpoint(
        {
          ...checkpoint.value,
          phase: "aborted",
          errorCode: "USER_CANCELLED",
          errorMessage: "Migration cancelled by user before atomic_switch",
          updatedAt: nowIso,
        },
        options?.writeKey,
        options?.readKey,
      );
    }
    if (store) {
      const runs = await store.listRuns();
      for (const row of runs) {
        if (
          row.sourceVaultId === vaultId &&
          row.phase !== "atomic_switch" &&
          row.phase !== "completed" &&
          row.phase !== "aborted"
        ) {
          await store.upsertRun({
            ...row,
            phase: "aborted",
            errorCode: "USER_CANCELLED",
            errorMessage: "Migration cancelled by user before atomic_switch",
            updatedAt: nowIso,
          });
        }
      }
    }
  } finally {
    await ownedStore?.close();
  }
}
