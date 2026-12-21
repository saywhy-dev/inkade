import { asWorkspaceId, computeSyncNamespaceId } from "@inkade/core";
import {
  isStorageMigrationTerminalComplete,
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  shouldResumeStorageMigrationForward,
  type StorageMigrationRecord,
} from "@inkade/core/worker-safe";
import { computeSyncNamespace } from "@inkade/sync-engine";
import { checkSqliteIntegrity, ensureSqliteSyncSchema } from "@inkade/sync-engine/sqlite-adapter";
import { MOBILE_KV_KEYS } from "./keys.ts";
import {
  commitMobileMigrationFence,
  readPersistedMobileStorageMigrationRecord,
} from "./mobile-storage-fence.ts";
import {
  assertFenceHealthy,
  buildContractValue,
  buildMigrationRecord,
  collectPreservedKvSnapshot,
  computeClientIdHash,
  copyAndReconcileSourceToTarget,
  countsEqual,
  DEFAULT_MIGRATION_KV_ADAPTER,
  MobileStorageMigrationError,
  readMigrationCounts,
  readPendingBlobChecksums,
  safeDeletePartialTarget,
  toTypedMigrationError,
  tryRecordPreCommitAbort,
  wrapWithDropReplicaGuard,
  writeMigrationRecordStrict,
  type MobileStorageMigrationErrorCode,
  type MobileStorageMigrationFaultPoint,
  type MobileStorageMigrationKvAdapter,
  type MobileStorageMigrationStage,
} from "./mobile-storage-migration-io.ts";
import {
  DEFAULT_MOBILE_SYNC_DB_NAME,
  deleteMobileSyncNamespacePhysically,
  interruptAndCloseMobileDbForMigration,
  isMobileSyncDbOpenedInProcess,
  listPersistedKnownMobileSyncDbs,
  MOBILE_SYNC_SCHEMA_CONTRACT_KEY,
  openRawMobileSqliteExecutor,
  recordKnownMobileSyncDb,
  resolveMobileSyncDbName,
} from "./sync-sqlite-store.ts";

export {
  MobileStorageMigrationError,
  type MobileStorageMigrationErrorCode,
  type MobileStorageMigrationFaultPoint,
  type MobileStorageMigrationKvAdapter,
  type MobileStorageMigrationStage,
};

export interface MobileSyncStorageIdentity {
  readonly serverOrigin: string;
  readonly serverInstanceId?: string | null | undefined;
  readonly workspaceId: string;
  readonly principalId: string;
}

export interface MobileStorageMigrationOptions {
  readonly identity: MobileSyncStorageIdentity;
  readonly fromStorageVersion?: number | undefined;
  readonly toStorageVersion?: number | undefined;
  readonly explicitFromNamespace?: string | undefined;
  readonly explicitToNamespace?: string | undefined;
  readonly kv?: MobileStorageMigrationKvAdapter | undefined;
  readonly now?: (() => string) | undefined;
  readonly verifyVoiceFileExists?: ((uri: string) => boolean) | undefined;
  readonly onStageEvent?:
    | ((stage: string, record: StorageMigrationRecord | null) => void)
    | undefined;
  readonly faultInjector?:
    | ((point: MobileStorageMigrationFaultPoint) => void | Promise<void>)
    | undefined;
  readonly deleteNamespaceFn?:
    | ((dbName: string, options?: { readonly persisted?: boolean | undefined }) => Promise<void>)
    | undefined;
}

export interface MobileStorageMigrationCandidateScan {
  readonly candidateNamespaces: readonly string[];
  readonly candidateDbNames: readonly string[];
  readonly v3Hex32Candidates: readonly string[];
  readonly v3Hex24Candidates: readonly string[];
  readonly targetNamespace: string;
  readonly targetDbName: string;
}

export interface MobileStorageMigrationResult {
  readonly status: "noop" | "migrated" | "resumed_completed" | "already_completed";
  readonly fromDbName: string | null;
  readonly toDbName: string;
  readonly fromNamespace: string | null;
  readonly toNamespace: string;
  readonly record: StorageMigrationRecord | null;
  readonly dropReplicaZoneTriggered: boolean;
}

export interface MobileStorageRollbackResult {
  readonly rolledBack: boolean;
  readonly cleanedTargetDbName: string | null;
}

let migrationMutexTail: Promise<void> = Promise.resolve();

function withMigrationMutex<T>(task: () => Promise<T>): Promise<T> {
  const next = migrationMutexTail.then(task, task);
  migrationMutexTail = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export function resetMobileStorageMigrationStateForTesting(): void {
  migrationMutexTail = Promise.resolve();
}

export function readMobileStorageMigrationRecord(
  kv: MobileStorageMigrationKvAdapter = DEFAULT_MIGRATION_KV_ADAPTER,
) {
  return readPersistedMobileStorageMigrationRecord(kv.read);
}

/**
 * Computes all legacy candidate namespaces/DB filenames across both historical hash formats
 * (DEC-3: 32-hex `computeSyncNamespaceId` + 24-hex `computeSyncNamespace`) plus the default DB.
 */
export function scanMobileLegacyNamespaceCandidates(
  identity: MobileSyncStorageIdentity,
  fromStorageVersion: number = LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  toStorageVersion: number = LOCAL_SYNC_STORAGE_VERSION,
  explicitFromNamespace?: string,
  explicitToNamespace?: string,
): MobileStorageMigrationCandidateScan {
  const v3Hex32Candidates: string[] = [];
  const v3Hex24Candidates: string[] = [];
  const candidateNamespaces = new Set<string>();
  const trimmedInstance =
    typeof identity.serverInstanceId === "string" ? identity.serverInstanceId.trim() : "";

  if (explicitFromNamespace?.trim()) {
    candidateNamespaces.add(explicitFromNamespace.trim());
  }

  const hex24 = computeSyncNamespace({
    serverOrigin: identity.serverOrigin,
    serverInstanceId: trimmedInstance || null,
    workspaceId: asWorkspaceId(identity.workspaceId),
    principalId: identity.principalId,
    storageVersion: fromStorageVersion,
  });
  v3Hex24Candidates.push(hex24);
  candidateNamespaces.add(hex24);

  if (trimmedInstance) {
    const hex32Instance = computeSyncNamespaceId(
      trimmedInstance,
      identity.workspaceId,
      identity.principalId,
      fromStorageVersion,
    );
    v3Hex32Candidates.push(hex32Instance);
    candidateNamespaces.add(hex32Instance);
  }
  const hex32Origin = computeSyncNamespaceId(
    identity.serverOrigin,
    identity.workspaceId,
    identity.principalId,
    fromStorageVersion,
  );
  if (!v3Hex32Candidates.includes(hex32Origin)) {
    v3Hex32Candidates.push(hex32Origin);
  }
  candidateNamespaces.add(hex32Origin);

  const candidateDbNames = new Set<string>();
  for (const ns of candidateNamespaces) {
    candidateDbNames.add(resolveMobileSyncDbName(ns));
  }
  candidateDbNames.add(DEFAULT_MOBILE_SYNC_DB_NAME);

  const targetNamespace =
    explicitToNamespace?.trim() ||
    computeSyncNamespace({
      serverOrigin: identity.serverOrigin,
      serverInstanceId: trimmedInstance || null,
      workspaceId: asWorkspaceId(identity.workspaceId),
      principalId: identity.principalId,
      storageVersion: toStorageVersion,
    });

  return {
    candidateNamespaces: [...candidateNamespaces],
    candidateDbNames: [...candidateDbNames],
    v3Hex32Candidates,
    v3Hex24Candidates,
    targetNamespace,
    targetDbName: resolveMobileSyncDbName(targetNamespace),
  };
}

async function resolveActiveLegacySourceDb(
  scan: MobileStorageMigrationCandidateScan,
  explicitFromNamespace?: string,
): Promise<{ readonly namespace: string; readonly dbName: string } | null> {
  const persisted = new Set(await listPersistedKnownMobileSyncDbs());
  const explicitDb = explicitFromNamespace?.trim()
    ? resolveMobileSyncDbName(explicitFromNamespace.trim())
    : null;
  const orderedPairs: Array<{ readonly namespace: string; readonly dbName: string }> = [];
  if (explicitFromNamespace?.trim() && explicitDb) {
    orderedPairs.push({ namespace: explicitFromNamespace.trim(), dbName: explicitDb });
  }
  for (const ns of scan.v3Hex24Candidates) {
    orderedPairs.push({ namespace: ns, dbName: resolveMobileSyncDbName(ns) });
  }
  for (const ns of scan.v3Hex32Candidates) {
    orderedPairs.push({ namespace: ns, dbName: resolveMobileSyncDbName(ns) });
  }
  orderedPairs.push({ namespace: "default", dbName: DEFAULT_MOBILE_SYNC_DB_NAME });

  const seenDbNames = new Set<string>();
  for (const pair of orderedPairs) {
    if (pair.dbName === scan.targetDbName || seenDbNames.has(pair.dbName)) continue;
    seenDbNames.add(pair.dbName);
    if (
      !persisted.has(pair.dbName) &&
      !isMobileSyncDbOpenedInProcess(pair.dbName) &&
      pair.dbName !== explicitDb
    ) {
      continue;
    }
    const opened = await openRawMobileSqliteExecutor(pair.dbName);
    try {
      const tables = await opened.executor.all<{ readonly name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('local_outbox_mutations', 'local_outbox_meta', 'local_replica_meta')",
      );
      if (tables.length > 0) return pair;
    } finally {
      await opened.close();
    }
  }
  return null;
}

async function verifyTargetReadabilityAndAdvance(params: {
  readonly record: StorageMigrationRecord;
  readonly kv: MobileStorageMigrationKvAdapter;
  readonly now: () => string;
  readonly onStageEvent?: MobileStorageMigrationOptions["onStageEvent"];
  readonly faultInjector?: MobileStorageMigrationOptions["faultInjector"];
  readonly onDropDetected: () => void;
}): Promise<StorageMigrationRecord> {
  const { record, kv, now } = params;
  const fromDbName = resolveMobileSyncDbName(record.fromNamespace);
  const toDbName = resolveMobileSyncDbName(record.toNamespace);
  const expectedContract = buildContractValue(record.toStorageVersion);

  commitMobileMigrationFence(fromDbName, toDbName);
  await recordKnownMobileSyncDb(toDbName);

  const opened = await openRawMobileSqliteExecutor(toDbName);
  try {
    const guarded = wrapWithDropReplicaGuard(opened.executor, params.onDropDetected);
    await ensureSqliteSyncSchema(guarded);
    await guarded.run(
      "INSERT INTO local_outbox_meta (key, value_text) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text",
      [MOBILE_SYNC_SCHEMA_CONTRACT_KEY, expectedContract],
    );
    await params.faultInjector?.("stage5_verify");

    assertFenceHealthy(kv);
    const metaContract = await guarded.get<{ readonly value_text?: unknown }>(
      "SELECT value_text FROM local_outbox_meta WHERE key = ?",
      [MOBILE_SYNC_SCHEMA_CONTRACT_KEY],
    );
    if (metaContract?.value_text !== expectedContract) {
      throw new MobileStorageMigrationError(
        "VERIFICATION_FAILED",
        "stage5_verify",
        `Target contract mismatch on "${toDbName}": expected "${expectedContract}"`,
      );
    }

    const integrity = await checkSqliteIntegrity(guarded);
    if (!integrity.ok) {
      throw new MobileStorageMigrationError(
        "VERIFICATION_FAILED",
        "stage5_verify",
        `Target integrity_check failed: ${integrity.messages.join("; ")}`,
      );
    }

    const kvSnap = collectPreservedKvSnapshot(kv);
    const counts = await readMigrationCounts(guarded, kvSnap.draftCount);
    if (!countsEqual(counts, record.counts)) {
      throw new MobileStorageMigrationError(
        "VERIFICATION_FAILED",
        "stage5_verify",
        `Stage 5 count mismatch on "${toDbName}"`,
      );
    }

    if ((await computeClientIdHash(guarded)) !== record.clientIdHash) {
      throw new MobileStorageMigrationError(
        "VERIFICATION_FAILED",
        "stage5_verify",
        `Stage 5 clientIdHash mismatch on "${toDbName}"`,
      );
    }

    const targetBlobChecksums = await readPendingBlobChecksums(guarded, "stage5_verify");
    for (const [key, expectedSha] of Object.entries(record.checksums)) {
      if (key.startsWith("blob:") && targetBlobChecksums[key] !== expectedSha) {
        throw new MobileStorageMigrationError(
          "VERIFICATION_FAILED",
          "stage5_verify",
          `Stage 5 blob checksum mismatch for "${key}"`,
        );
      }
    }
  } finally {
    await opened.close();
  }

  const verifiedRecord = buildMigrationRecord({
    ...record,
    phase: "verified",
    updatedAt: now(),
    completedAt: null,
    lastError: null,
  });
  writeMigrationRecordStrict(kv, verifiedRecord, "stage5_verify");
  params.onStageEvent?.("stage5_verify", verifiedRecord);
  return verifiedRecord;
}

async function cleanupLegacySourceAndComplete(params: {
  readonly record: StorageMigrationRecord;
  readonly kv: MobileStorageMigrationKvAdapter;
  readonly now: () => string;
  readonly deleteFn: (
    dbName: string,
    options?: { readonly persisted?: boolean | undefined },
  ) => Promise<void>;
  readonly onStageEvent?: MobileStorageMigrationOptions["onStageEvent"];
  readonly faultInjector?: MobileStorageMigrationOptions["faultInjector"];
}): Promise<StorageMigrationRecord> {
  const fromDbName = resolveMobileSyncDbName(params.record.fromNamespace);
  await params.faultInjector?.("stage6_before_cleanup");
  await params.faultInjector?.("stage6_during_cleanup");
  await params.deleteFn(fromDbName, { persisted: true });

  const doneAt = params.now();
  const completedRecord = buildMigrationRecord({
    ...params.record,
    phase: "completed",
    updatedAt: doneAt,
    completedAt: doneAt,
    lastError: null,
  });
  writeMigrationRecordStrict(params.kv, completedRecord, "stage6_cleanup");
  params.onStageEvent?.("stage6_cleanup", completedRecord);
  return completedRecord;
}

/**
 * Cleans up any partial target DB left behind by a pre-commit crash (`preparing`, `copying`,
 * `reconciling`, `aborted`) without touching the source v3 DB, voice files, or crash drafts.
 */
export function rollbackIncompleteMobileStorageMigration(options?: {
  readonly kv?: MobileStorageMigrationKvAdapter | undefined;
  readonly deleteNamespaceFn?:
    | ((dbName: string, options?: { readonly persisted?: boolean | undefined }) => Promise<void>)
    | undefined;
}): Promise<MobileStorageRollbackResult> {
  return withMigrationMutex(async () => {
    const kv = options?.kv ?? DEFAULT_MIGRATION_KV_ADAPTER;
    const deleteFn = options?.deleteNamespaceFn ?? deleteMobileSyncNamespacePhysically;
    const existing = readPersistedMobileStorageMigrationRecord(kv.read);
    if (existing.status === "missing") {
      return { rolledBack: false, cleanedTargetDbName: null };
    }
    if (existing.status === "corrupt") {
      throw new MobileStorageMigrationError(
        "CORRUPT_MIGRATION_RECORD",
        "stage1_isolate",
        `Cannot roll back corrupt migration record (${existing.reason}): ${existing.detail}`,
        { recoverable: false },
      );
    }
    if (
      shouldResumeStorageMigrationForward(existing.record) ||
      isStorageMigrationTerminalComplete(existing.record)
    ) {
      return { rolledBack: false, cleanedTargetDbName: null };
    }
    const targetDbName = resolveMobileSyncDbName(existing.record.toNamespace);
    const persisted = new Set(await listPersistedKnownMobileSyncDbs());
    let cleanedTargetDbName: string | null = null;
    if (persisted.has(targetDbName) || isMobileSyncDbOpenedInProcess(targetDbName)) {
      await deleteFn(targetDbName, { persisted: true });
      cleanedTargetDbName = targetDbName;
    }
    kv.remove(MOBILE_KV_KEYS.storageMigrationV3ToV4);
    return { rolledBack: true, cleanedTargetDbName };
  });
}

async function runResumeForwardFlow(params: {
  readonly record: StorageMigrationRecord;
  readonly kv: MobileStorageMigrationKvAdapter;
  readonly now: () => string;
  readonly deleteFn: (
    dbName: string,
    options?: { readonly persisted?: boolean | undefined },
  ) => Promise<void>;
  readonly onStageEvent?: MobileStorageMigrationOptions["onStageEvent"];
  readonly faultInjector?: MobileStorageMigrationOptions["faultInjector"];
}): Promise<MobileStorageMigrationResult> {
  let dropReplicaZoneTriggered = false;
  const onDropDetected = () => {
    dropReplicaZoneTriggered = true;
  };
  const verified = await verifyTargetReadabilityAndAdvance({
    record: params.record,
    kv: params.kv,
    now: params.now,
    onStageEvent: params.onStageEvent,
    faultInjector: params.faultInjector,
    onDropDetected,
  });
  const completed = await cleanupLegacySourceAndComplete({
    record: verified,
    kv: params.kv,
    now: params.now,
    deleteFn: params.deleteFn,
    onStageEvent: params.onStageEvent,
    faultInjector: params.faultInjector,
  });
  return {
    status: "resumed_completed",
    fromDbName: resolveMobileSyncDbName(completed.fromNamespace),
    toDbName: resolveMobileSyncDbName(completed.toNamespace),
    fromNamespace: completed.fromNamespace,
    toNamespace: completed.toNamespace,
    record: completed,
    dropReplicaZoneTriggered,
  };
}

/**
 * Executes the six-stage atomic Mobile physical storage migration (`v3 -> v4`).
 * Lossless no-op when `toStorageVersion <= fromStorageVersion` and no committed/verified record
 * exists. Fails closed on corrupt generation fence or corrupt migration record without deleting raw KV.
 */
export function runMobileStorageMigration(
  options: MobileStorageMigrationOptions,
): Promise<MobileStorageMigrationResult> {
  return withMigrationMutex(async () => {
    const kv = options.kv ?? DEFAULT_MIGRATION_KV_ADAPTER;
    const now = options.now ?? (() => new Date().toISOString());
    const deleteFn = options.deleteNamespaceFn ?? deleteMobileSyncNamespacePhysically;
    const fromStorageVersion = options.fromStorageVersion ?? LEGACY_LOCAL_SYNC_STORAGE_VERSION;
    const toStorageVersion = options.toStorageVersion ?? LOCAL_SYNC_STORAGE_VERSION;
    const scan = scanMobileLegacyNamespaceCandidates(
      options.identity,
      fromStorageVersion,
      toStorageVersion,
      options.explicitFromNamespace,
      options.explicitToNamespace,
    );

    const existing = readPersistedMobileStorageMigrationRecord(kv.read);
    if (existing.status === "corrupt") {
      throw new MobileStorageMigrationError(
        "CORRUPT_MIGRATION_RECORD",
        "stage1_isolate",
        `Persisted mobile storage migration record is corrupt (${existing.reason}): ${existing.detail}`,
        { recoverable: false },
      );
    }
    if (existing.status === "ok" && shouldResumeStorageMigrationForward(existing.record)) {
      return runResumeForwardFlow({
        record: existing.record,
        kv,
        now,
        deleteFn,
        onStageEvent: options.onStageEvent,
        faultInjector: options.faultInjector,
      });
    }
    if (
      existing.status === "ok" &&
      isStorageMigrationTerminalComplete(existing.record) &&
      (toStorageVersion <= fromStorageVersion ||
        (existing.record.fromStorageVersion === fromStorageVersion &&
          existing.record.toStorageVersion === toStorageVersion &&
          existing.record.toNamespace === scan.targetNamespace))
    ) {
      return {
        status: "already_completed",
        fromDbName: resolveMobileSyncDbName(existing.record.fromNamespace),
        toDbName: resolveMobileSyncDbName(existing.record.toNamespace),
        fromNamespace: existing.record.fromNamespace,
        toNamespace: existing.record.toNamespace,
        record: existing.record,
        dropReplicaZoneTriggered: false,
      };
    }
    if (existing.status === "ok" && !shouldResumeStorageMigrationForward(existing.record) && !isStorageMigrationTerminalComplete(existing.record)) {
      const staleTargetDbName = resolveMobileSyncDbName(existing.record.toNamespace);
      const persisted = new Set(await listPersistedKnownMobileSyncDbs());
      if (persisted.has(staleTargetDbName) || isMobileSyncDbOpenedInProcess(staleTargetDbName)) {
        await safeDeletePartialTarget(staleTargetDbName, deleteFn);
      }
      kv.remove(MOBILE_KV_KEYS.storageMigrationV3ToV4);
    }
    if (toStorageVersion <= fromStorageVersion) {
      return {
        status: "noop",
        fromDbName: null,
        toDbName: scan.targetDbName,
        fromNamespace: null,
        toNamespace: scan.targetNamespace,
        record: null,
        dropReplicaZoneTriggered: false,
      };
    }

    assertFenceHealthy(kv);
    const source = await resolveActiveLegacySourceDb(scan, options.explicitFromNamespace);
    if (!source) {
      return {
        status: "noop",
        fromDbName: null,
        toDbName: scan.targetDbName,
        fromNamespace: null,
        toNamespace: scan.targetNamespace,
        record: null,
        dropReplicaZoneTriggered: false,
      };
    }

    // Remove any orphaned partial target DB left behind by a pre-record SIGKILL.
    const persistedBeforeCopy = new Set(await listPersistedKnownMobileSyncDbs());
    if (
      persistedBeforeCopy.has(scan.targetDbName) ||
      isMobileSyncDbOpenedInProcess(scan.targetDbName)
    ) {
      await safeDeletePartialTarget(scan.targetDbName, deleteFn);
    }

    await interruptAndCloseMobileDbForMigration(source.dbName);
    const startedAt = now();
    const emptyCounts = { outbox: 0, deadLetters: 0, pendingBlobs: 0, aliases: 0, drafts: 0 };
    const preparingRecord = buildMigrationRecord({
      fromStorageVersion,
      toStorageVersion,
      fromNamespace: source.namespace,
      toNamespace: scan.targetNamespace,
      phase: "preparing",
      startedAt,
      updatedAt: startedAt,
      committedAt: null,
      completedAt: null,
      checksums: {},
      counts: emptyCounts,
      clientIdHash: null,
      lastError: null,
    });
    writeMigrationRecordStrict(kv, preparingRecord, "stage1_isolate");
    options.onStageEvent?.("stage1_isolate", preparingRecord);

    let dropReplicaZoneTriggered = false;
    const onDropDetected = () => {
      dropReplicaZoneTriggered = true;
    };
    let committed = false;

    try {
      const copyingRecord = buildMigrationRecord({
        ...preparingRecord,
        phase: "copying",
        updatedAt: now(),
      });
      writeMigrationRecordStrict(kv, copyingRecord, "stage2_copy");
      options.onStageEvent?.("stage2_copy", copyingRecord);
      const reconciled = await copyAndReconcileSourceToTarget({
        sourceDbName: source.dbName,
        targetDbName: scan.targetDbName,
        kv,
        verifyVoiceFileExists: options.verifyVoiceFileExists,
        faultInjector: options.faultInjector,
        onReconcileStart: () => {
          const reconcilingRecord = buildMigrationRecord({
            ...copyingRecord,
            phase: "reconciling",
            updatedAt: now(),
          });
          writeMigrationRecordStrict(kv, reconcilingRecord, "stage3_reconcile");
          options.onStageEvent?.("stage3_reconcile", reconcilingRecord);
        },
        onDropDetected,
      });
      if (dropReplicaZoneTriggered) {
        throw new MobileStorageMigrationError(
          "RECONCILIATION_FAILED",
          "stage3_reconcile",
          "Migration unexpectedly triggered DROP_REPLICA_ZONE_SQL",
          { recoverable: true },
        );
      }

      await options.faultInjector?.("stage4_before_record_write");
      const commitAt = now();
      const committedRecord = buildMigrationRecord({
        fromStorageVersion,
        toStorageVersion,
        fromNamespace: source.namespace,
        toNamespace: scan.targetNamespace,
        phase: "committed",
        startedAt,
        updatedAt: commitAt,
        committedAt: commitAt,
        completedAt: null,
        checksums: {
          ...reconciled.checksums,
          contractValue: buildContractValue(toStorageVersion),
        },
        counts: reconciled.counts,
        clientIdHash: reconciled.clientIdHash,
        lastError: null,
      });
      writeMigrationRecordStrict(kv, committedRecord, "stage4_commit");
      committed = true;
      options.onStageEvent?.("stage4_commit", committedRecord);
      await options.faultInjector?.("stage4_after_record_write");

      const verifiedRecord = await verifyTargetReadabilityAndAdvance({
        record: committedRecord,
        kv,
        now,
        onStageEvent: options.onStageEvent,
        faultInjector: options.faultInjector,
        onDropDetected,
      });
      const completedRecord = await cleanupLegacySourceAndComplete({
        record: verifiedRecord,
        kv,
        now,
        deleteFn,
        onStageEvent: options.onStageEvent,
        faultInjector: options.faultInjector,
      });
      return {
        status: "migrated",
        fromDbName: source.dbName,
        toDbName: scan.targetDbName,
        fromNamespace: source.namespace,
        toNamespace: scan.targetNamespace,
        record: completedRecord,
        dropReplicaZoneTriggered,
      };
    } catch (err) {
      const typedErr = toTypedMigrationError(err, committed ? "stage5_verify" : "stage2_copy");
      if (!committed) {
        await safeDeletePartialTarget(scan.targetDbName, deleteFn);
        tryRecordPreCommitAbort(
          kv,
          { fromStorageVersion, toStorageVersion, fromNamespace: source.namespace, toNamespace: scan.targetNamespace, startedAt, now },
          typedErr.message,
        );
      }
      throw typedErr;
    }
  });
}
