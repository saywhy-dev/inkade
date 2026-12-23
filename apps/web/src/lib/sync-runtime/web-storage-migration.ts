import { defineLiteralSet, ignoreExpectedError } from "@inkade/core";
import {
  isStorageMigrationTerminalComplete,
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
  shouldResumeStorageMigrationForward,
  type StorageMigrationPhase,
  type StorageMigrationRecord,
} from "@inkade/core/worker-safe";
import type { SyncNamespaceMeta } from "@inkade/sync-engine";
import {
  isQuotaExceededError,
  LEADER_CHANNEL_PREFIX,
  SyncNamespaceRegistry,
  type BroadcastChannelLike,
  type KeyValueStorageLike,
  type OpfsDirectoryHandleLike,
  type WaSqliteBackendDependencies,
  type WebLockManagerLike,
} from "@inkade/sync-engine/browser";
import { getWebMirrorExportBaselineNamespaceKey } from "../web-mirror-export-baseline-keys.ts";
import { inspectPersistedGenerationFenceSync } from "./web-session-fence.ts";
import {
  getSyncClientIdStorageKey,
  hasAnyWebStorageMigrationRecord,
  inspectWebStorageMigrationRecord,
  resolveMigrationKeyValueStorage,
  WebStorageMigrationError,
  writeWebStorageMigrationRecordStrict,
} from "./web-storage-migration-guard.ts";
import {
  copyNamespaceDataPreservingSource,
  deriveWebSyncNamespaceCandidates,
  destroyNamespacePhysicalResources,
  reconcileCopiedNamespace,
  verifyTargetReadableStrict,
  type WebStorageMigrationNamespaceHandle,
  type WebStorageMigrationNamespaceIdentity,
} from "./web-storage-migration-ops.ts";

export {
  assertNamespaceNotSupersededByStorageMigration,
  getWebStorageMigrationRecordKey,
  SYNC_CLIENT_ID_KEY_PREFIX,
  WebStorageMigrationError,
  type WebStorageMigrationErrorCode,
} from "./web-storage-migration-guard.ts";
export {
  deriveWebSyncNamespaceCandidates,
  type WebStorageMigrationNamespaceHandle,
  type WebStorageMigrationNamespaceIdentity,
} from "./web-storage-migration-ops.ts";

const WEB_STORAGE_MIGRATION_LOCK_PREFIX = "inkade_sync_migrate_" as const;

export type WebStorageMigrationPhaseHook = (
  phase: StorageMigrationPhase | "post_switch_pre_verify" | "post_cleanup_pre_complete",
  record: StorageMigrationRecord,
) => Promise<void> | void;

const WEB_STORAGE_OPEN_MODES = /*#__PURE__*/ defineLiteralSet(["read", "write"]);
type WebStorageOpenMode =
  | typeof WEB_STORAGE_OPEN_MODES.byKey.Read
  | typeof WEB_STORAGE_OPEN_MODES.byKey.Write;

export interface WebStorageMigrationOptions {
  readonly identity: WebStorageMigrationNamespaceIdentity;
  readonly fromStorageVersion?: number | undefined;
  readonly toStorageVersion?: number | undefined;
  readonly storage?: KeyValueStorageLike | undefined;
  readonly registry?: SyncNamespaceRegistry | null | undefined;
  readonly webLocks?: WebLockManagerLike | null | undefined;
  readonly broadcastChannelFactory?: ((name: string) => BroadcastChannelLike) | null | undefined;
  readonly openNamespace: (
    namespace: string,
    mode: WebStorageOpenMode,
  ) => Promise<WebStorageMigrationNamespaceHandle | null>;
  readonly destroyNamespaceStorage?: ((namespace: string) => Promise<void>) | undefined;
  readonly hasNamespaceData?: ((namespace: string) => Promise<boolean> | boolean) | undefined;
  readonly hasActiveHandles?: ((namespace: string) => Promise<boolean> | boolean) | undefined;
  readonly closeOldHandles?: ((namespace: string) => Promise<void> | void) | undefined;
  readonly opfsRoot?: OpfsDirectoryHandleLike | null | undefined;
  readonly idbFactory?: IDBFactory | null | undefined;
  readonly backendDeps?: WaSqliteBackendDependencies | undefined;
  readonly sessionGeneration?: number | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly onPhaseCheckpoint?: WebStorageMigrationPhaseHook | undefined;
}

export interface WebStorageMigrationResult {
  readonly status: "noop" | "migrated" | "resumed" | "already_completed" | "rolled_back";
  readonly activeNamespace: string;
  readonly migratedFrom: string | null;
  readonly record: StorageMigrationRecord | null;
  readonly sourceCandidates: readonly string[];
}

const inProcessMutexTail = new Map<string, Promise<void>>();

async function withInProcessMutex<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = inProcessMutexTail.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  inProcessMutexTail.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (inProcessMutexTail.get(key) === chained) {
      inProcessMutexTail.delete(key);
    }
  }
}

function resolveDefaultWebLocks(): WebLockManagerLike | null {
  if (typeof navigator !== "undefined" && "locks" in navigator && navigator.locks !== undefined) {
    return navigator.locks;
  }
  return null;
}

async function withMigrationLock<T>(
  lockName: string,
  webLocks: WebLockManagerLike | null | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const locks = webLocks === undefined ? resolveDefaultWebLocks() : webLocks;
  if (locks) {
    return locks.request(lockName, {}, () => fn());
  }
  return withInProcessMutex(lockName, fn);
}

function broadcastDbClosing(
  fromNamespace: string,
  channelFactory?: ((name: string) => BroadcastChannelLike) | null,
): void {
  const channelName = `${LEADER_CHANNEL_PREFIX}${fromNamespace}`;
  if (channelFactory) {
    const ch = channelFactory(channelName);
    try {
      ch.postMessage({ type: "db_closing" });
    } finally {
      ch.close();
    }
    return;
  }
  if (channelFactory === null || typeof globalThis.BroadcastChannel !== "function") {
    return;
  }
  const ch = new globalThis.BroadcastChannel(channelName);
  try {
    ch.postMessage({ type: "db_closing" });
  } finally {
    ch.close();
  }
}

function assertFenceHealthy(storage: KeyValueStorageLike | null): void {
  const inspection = inspectPersistedGenerationFenceSync(storage ?? undefined);
  if (inspection.status === "corrupt") {
    throw new WebStorageMigrationError(
      "corrupt_fence",
      `Refusing storage migration: persisted generation fence is corrupt (${inspection.reason}): ${inspection.detail}`,
    );
  }
}

function buildMigrationRecord(args: {
  readonly fromStorageVersion: number;
  readonly toStorageVersion: number;
  readonly fromNamespace: string;
  readonly toNamespace: string;
  readonly phase: StorageMigrationPhase;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly committedAt: string | null;
  readonly completedAt: string | null;
  readonly checksums: Readonly<Record<string, string>>;
  readonly counts: StorageMigrationRecord["counts"];
  readonly clientIdHash: string | null;
  readonly lastError: string | null;
}): StorageMigrationRecord {
  return {
    schemaVersion: STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
    surface: "web",
    fromStorageVersion: args.fromStorageVersion,
    toStorageVersion: args.toStorageVersion,
    fromNamespace: args.fromNamespace,
    toNamespace: args.toNamespace,
    phase: args.phase,
    startedAt: args.startedAt,
    updatedAt: args.updatedAt,
    committedAt: args.committedAt,
    completedAt: args.completedAt,
    checksums: args.checksums,
    counts: args.counts,
    clientIdHash: args.clientIdHash,
    lastError: args.lastError,
  };
}

function buildTargetNamespaceMeta(
  identity: WebStorageMigrationNamespaceIdentity,
  namespace: string,
  storageVersion: number,
  nowIso: string,
): SyncNamespaceMeta {
  return {
    namespace,
    serverInstanceId: identity.serverInstanceId ?? null,
    serverOrigin: identity.serverOrigin,
    workspaceId: identity.workspaceId,
    principalId: identity.principalId,
    updatedAt: nowIso,
    protocolVersion: storageVersion,
  };
}

function bindRegistryToTarget(
  registry: SyncNamespaceRegistry | null,
  identity: WebStorageMigrationNamespaceIdentity,
  targetNamespace: string,
  storageVersion: number,
  nowIso: string,
): void {
  if (!registry) return;
  const meta = buildTargetNamespaceMeta(identity, targetNamespace, storageVersion, nowIso);
  registry.setActiveNamespace(meta);
  const readBack = registry.getLastActiveNamespace();
  if (!readBack || readBack.namespace !== targetNamespace) {
    throw new WebStorageMigrationError(
      "migration_aborted",
      `Failed verifying active namespace switch to "${targetNamespace}"`,
      { toNamespace: targetNamespace },
    );
  }
}

async function detectPopulatedSourceNamespace(args: {
  readonly candidates: readonly string[];
  readonly storage: KeyValueStorageLike | null;
  readonly registry: SyncNamespaceRegistry | null;
  readonly hasNamespaceData?: ((namespace: string) => Promise<boolean> | boolean) | undefined;
}): Promise<string | null> {
  const known = new Set<string>(
    args.registry ? args.registry.listKnownNamespaces().map((item) => item.namespace) : [],
  );
  const activeNs = args.registry?.getLastActiveNamespace()?.namespace ?? null;
  for (const candidate of args.candidates) {
    if (candidate === activeNs || known.has(candidate)) {
      return candidate;
    }
    if (args.storage !== null && args.storage.getItem(getSyncClientIdStorageKey(candidate)) !== null) {
      return candidate;
    }
    if (
      args.storage !== null &&
      args.storage.getItem(getWebMirrorExportBaselineNamespaceKey(candidate)) !== null
    ) {
      return candidate;
    }
    if (args.hasNamespaceData && (await args.hasNamespaceData(candidate))) {
      return candidate;
    }
  }
  return null;
}

async function cleanupPartialTargetSafely(args: {
  readonly targetNamespace: string;
  readonly storage: KeyValueStorageLike | null;
  readonly destroyNamespaceStorage?: ((namespace: string) => Promise<void>) | undefined;
  readonly backendDeps?: WaSqliteBackendDependencies | undefined;
  readonly sessionGeneration?: number | undefined;
}): Promise<void> {
  try {
    await destroyNamespacePhysicalResources({
      namespace: args.targetNamespace,
      storage: args.storage,
      sessionGeneration: args.sessionGeneration,
      destroyNamespaceStorage: args.destroyNamespaceStorage,
      backendDeps: args.backendDeps,
      clearClientAndBaselineKeys: true,
    });
  } catch (cleanupErr) {
    console.warn(
      `[web-storage-migration] partial target cleanup failed for "${args.targetNamespace}"`,
      cleanupErr,
    );
  }
}

async function completePostCommitStages(args: {
  readonly options: WebStorageMigrationOptions;
  readonly storage: KeyValueStorageLike | null;
  readonly registry: SyncNamespaceRegistry | null;
  readonly initialRecord: StorageMigrationRecord;
  readonly nowIso: () => string;
}): Promise<StorageMigrationRecord> {
  const { options, storage, registry, nowIso } = args;
  let record = args.initialRecord;
  const { fromNamespace, toNamespace, toStorageVersion } = record;

  // Re-assert Stage 4 registry binding in case the crash occurred between persisting `committed`
  // and updating `last_active_namespace` / `known_namespaces`.
  bindRegistryToTarget(registry, options.identity, toNamespace, toStorageVersion, nowIso());
  await options.onPhaseCheckpoint?.("post_switch_pre_verify", record);

  // Stage 5: Strict readable verification of target namespace.
  const targetHandle = await options.openNamespace(
    toNamespace,
    WEB_STORAGE_OPEN_MODES.byKey.Read,
  );
  if (!targetHandle) {
    throw new WebStorageMigrationError(
      "verification_failed",
      `Unable to open target namespace "${toNamespace}" for strict verification`,
      { fromNamespace, toNamespace },
    );
  }
  try {
    await verifyTargetReadableStrict({
      target: targetHandle,
      storage,
      expectedCounts: record.counts,
      expectedChecksums: record.checksums,
      expectedClientIdHash: record.clientIdHash,
      fromNamespace,
    });
    assertFenceHealthy(storage);
  } finally {
    await targetHandle.close();
  }

  record = buildMigrationRecord({
    ...record,
    phase: "verified",
    updatedAt: nowIso(),
    completedAt: null,
    lastError: null,
  });
  writeWebStorageMigrationRecordStrict(record, storage ?? undefined);
  await options.onPhaseCheckpoint?.("verified", record);

  // Stage 6: Only delete v3 AFTER Stage 5 passes and no old handles remain open.
  broadcastDbClosing(fromNamespace, options.broadcastChannelFactory);
  await options.closeOldHandles?.(fromNamespace);
  if (options.hasActiveHandles && (await options.hasActiveHandles(fromNamespace))) {
    throw new WebStorageMigrationError(
      "old_handle_busy",
      `Refusing to remove legacy namespace "${fromNamespace}" while an active handle remains open`,
      { fromNamespace, toNamespace },
    );
  }

  await options.onPhaseCheckpoint?.("post_cleanup_pre_complete", record);
  await destroyNamespacePhysicalResources({
    namespace: fromNamespace,
    storage,
    sessionGeneration: options.sessionGeneration,
    destroyNamespaceStorage: options.destroyNamespaceStorage,
    backendDeps: options.backendDeps,
    clearClientAndBaselineKeys: true,
  });
  registry?.removeNamespace(fromNamespace);

  record = buildMigrationRecord({
    ...record,
    phase: "completed",
    updatedAt: nowIso(),
    completedAt: nowIso(),
    lastError: null,
  });
  writeWebStorageMigrationRecordStrict(record, storage ?? undefined);
  await options.onPhaseCheckpoint?.("completed", record);
  return record;
}

async function rollbackPreCommitRecord(args: {
  readonly options: WebStorageMigrationOptions;
  readonly storage: KeyValueStorageLike | null;
  readonly record: StorageMigrationRecord;
  readonly nowIso: () => string;
}): Promise<StorageMigrationRecord> {
  const { options, storage, record, nowIso } = args;
  await cleanupPartialTargetSafely({
    targetNamespace: record.toNamespace,
    storage,
    destroyNamespaceStorage: options.destroyNamespaceStorage,
    backendDeps: options.backendDeps,
    sessionGeneration: options.sessionGeneration,
  });
  const aborted = buildMigrationRecord({
    ...record,
    phase: "aborted",
    updatedAt: nowIso(),
    committedAt: null,
    completedAt: null,
    lastError: record.lastError ?? "Aborted pre-commit migration during recovery",
  });
  writeWebStorageMigrationRecordStrict(aborted, storage ?? undefined);
  return aborted;
}

async function executeFullSixStageMigration(args: {
  readonly options: WebStorageMigrationOptions;
  readonly storage: KeyValueStorageLike | null;
  readonly registry: SyncNamespaceRegistry | null;
  readonly fromNamespace: string;
  readonly toNamespace: string;
  readonly fromStorageVersion: number;
  readonly toStorageVersion: number;
  readonly nowIso: () => string;
}): Promise<StorageMigrationRecord> {
  const {
    options,
    storage,
    registry,
    fromNamespace,
    toNamespace,
    fromStorageVersion,
    toStorageVersion,
    nowIso,
  } = args;
  const startedAt = nowIso();
  let currentRecord = buildMigrationRecord({
    fromStorageVersion,
    toStorageVersion,
    fromNamespace,
    toNamespace,
    phase: "preparing",
    startedAt,
    updatedAt: startedAt,
    committedAt: null,
    completedAt: null,
    checksums: {},
    counts: { outbox: 0, deadLetters: 0, pendingBlobs: 0, aliases: 0, drafts: 0 },
    clientIdHash: null,
    lastError: null,
  });

  // Stage 1: Single-writer isolation (already holding migration Web Lock).
  assertFenceHealthy(storage);
  broadcastDbClosing(fromNamespace, options.broadcastChannelFactory);
  await options.closeOldHandles?.(fromNamespace);
  try {
    writeWebStorageMigrationRecordStrict(currentRecord, storage ?? undefined);
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new WebStorageMigrationError(
        "quota_exceeded",
        `Stage 1 preparing failed due to storage quota exceeded: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err, fromNamespace, toNamespace },
      );
    }
    throw err;
  }
  await options.onPhaseCheckpoint?.("preparing", currentRecord);

  let sourceHandle: WebStorageMigrationNamespaceHandle | null = null;
  let targetHandle: WebStorageMigrationNamespaceHandle | null = null;
  let committed = false;

  try {
    // Stage 2: Copy all outbox tables, sidecar blobs, clientId, export baseline (keep v3 intact).
    currentRecord = buildMigrationRecord({
      ...currentRecord,
      phase: "copying",
      updatedAt: nowIso(),
    });
    writeWebStorageMigrationRecordStrict(currentRecord, storage ?? undefined);
    await options.onPhaseCheckpoint?.("copying", currentRecord);

    sourceHandle = await options.openNamespace(
      fromNamespace,
      WEB_STORAGE_OPEN_MODES.byKey.Read,
    );
    if (!sourceHandle) {
      throw new WebStorageMigrationError(
        "migration_aborted",
        `Unable to open source namespace "${fromNamespace}" for migration`,
        { fromNamespace, toNamespace },
      );
    }
    targetHandle = await options.openNamespace(
      toNamespace,
      WEB_STORAGE_OPEN_MODES.byKey.Write,
    );
    if (!targetHandle) {
      throw new WebStorageMigrationError(
        "migration_aborted",
        `Unable to open target namespace "${toNamespace}" for migration`,
        { fromNamespace, toNamespace },
      );
    }

    const snapshot = await copyNamespaceDataPreservingSource({
      source: sourceHandle,
      target: targetHandle,
      storage,
      opfsRoot: options.opfsRoot,
      idbFactory: options.idbFactory,
    });

    // Stage 3: Strict reconciliation of counts, blob SHA-256s, clientIdHash, drafts, integrity.
    currentRecord = buildMigrationRecord({
      ...currentRecord,
      phase: "reconciling",
      updatedAt: nowIso(),
      checksums: snapshot.checksums,
      counts: snapshot.counts,
      clientIdHash: snapshot.clientIdHash,
    });
    writeWebStorageMigrationRecordStrict(currentRecord, storage ?? undefined);
    await options.onPhaseCheckpoint?.("reconciling", currentRecord);

    const verifiedChecksums = await reconcileCopiedNamespace({
      target: targetHandle,
      storage,
      snapshot,
      fromNamespace,
    });

    await targetHandle.close();
    targetHandle = null;
    await sourceHandle.close();
    sourceHandle = null;

    // Stage 4: Persist committed migration record FIRST, then switch registry pointers.
    const committedAt = nowIso();
    currentRecord = buildMigrationRecord({
      ...currentRecord,
      phase: "committed",
      updatedAt: committedAt,
      committedAt,
      completedAt: null,
      checksums: verifiedChecksums,
      counts: snapshot.counts,
      clientIdHash: snapshot.clientIdHash,
      lastError: null,
    });
    writeWebStorageMigrationRecordStrict(currentRecord, storage ?? undefined);
    committed = true;
    await options.onPhaseCheckpoint?.("committed", currentRecord);

    return await completePostCommitStages({
      options,
      storage,
      registry,
      initialRecord: currentRecord,
      nowIso,
    });
  } catch (err) {
    if (targetHandle) {
      await targetHandle.close().catch((closeErr) => {
        ignoreExpectedError(closeErr, "cleanup_best_effort");
      });
    }
    if (sourceHandle) {
      await sourceHandle.close().catch((closeErr) => {
        ignoreExpectedError(closeErr, "cleanup_best_effort");
      });
    }
    const detail = err instanceof Error ? err.message : String(err);
    if (!committed) {
      await cleanupPartialTargetSafely({
        targetNamespace: toNamespace,
        storage,
        destroyNamespaceStorage: options.destroyNamespaceStorage,
        backendDeps: options.backendDeps,
        sessionGeneration: options.sessionGeneration,
      });
      const aborted = buildMigrationRecord({
        ...currentRecord,
        phase: "aborted",
        updatedAt: nowIso(),
        committedAt: null,
        completedAt: null,
        lastError: detail,
      });
      try {
        writeWebStorageMigrationRecordStrict(aborted, storage ?? undefined);
      } catch (recordErr) {
        ignoreExpectedError(recordErr, "cleanup_best_effort");
      }
    }
    if (err instanceof WebStorageMigrationError) throw err;
    throw new WebStorageMigrationError("migration_aborted", detail, {
      cause: err,
      fromNamespace,
      toNamespace,
    });
  }
}

/**
 * Runs the parameterized six-stage atomic Web storage migration (`fromStorageVersion -> toStorageVersion`)
 * with dual 32-hex / 24-hex legacy namespace scanning (DEC-3), Web Lock single-writer isolation,
 * forward crash resumption for post-commit records, and fail-closed corruption protection.
 */
export async function runWebStorageMigration(
  options: WebStorageMigrationOptions,
): Promise<WebStorageMigrationResult> {
  const fromStorageVersion = options.fromStorageVersion ?? LEGACY_LOCAL_SYNC_STORAGE_VERSION;
  const toStorageVersion = options.toStorageVersion ?? LOCAL_SYNC_STORAGE_VERSION;
  const storage = resolveMigrationKeyValueStorage(options.storage);
  const registry =
    options.registry !== undefined
      ? options.registry
      : storage
        ? new SyncNamespaceRegistry({ storage })
        : null;
  const nowIso = options.nowIso ?? (() => new Date().toISOString());

  const sourceCandidates = deriveWebSyncNamespaceCandidates(options.identity, fromStorageVersion);
  const targetCandidates = deriveWebSyncNamespaceCandidates(options.identity, toStorageVersion);
  const targetNamespace = targetCandidates[0] ?? sourceCandidates[0]!;

  // Fail closed immediately on corrupt fence before inspecting/changing anything.
  assertFenceHealthy(storage);

  const recordScope = {
    targetNamespace,
    candidateNamespaces:
      toStorageVersion <= fromStorageVersion
        ? sourceCandidates
        : [...new Set([...sourceCandidates, ...targetCandidates])],
  };
  const initialInspection = inspectWebStorageMigrationRecord(storage ?? undefined, recordScope);
  if (initialInspection.status === "corrupt") {
    throw new WebStorageMigrationError(
      "corrupt_migration_record",
      `Refusing storage migration: persisted record is corrupt (${initialInspection.reason}): ${initialInspection.detail}`,
    );
  }

  // Fast lossless no-op when version constants match and no matching migration record exists.
  if (initialInspection.status === "missing" && toStorageVersion <= fromStorageVersion) {
    return {
      status: "noop",
      activeNamespace: targetNamespace,
      migratedFrom: null,
      record: null,
      sourceCandidates,
    };
  }

  const recordMatchesThisIdentity =
    initialInspection.status === "ok" &&
    sourceCandidates.includes(initialInspection.record.fromNamespace) &&
    (toStorageVersion <= fromStorageVersion ||
      initialInspection.record.toNamespace === targetNamespace);

  const fromNamespace = recordMatchesThisIdentity
    ? initialInspection.record.fromNamespace
    : await detectPopulatedSourceNamespace({
        candidates: sourceCandidates,
        storage,
        registry,
        hasNamespaceData: options.hasNamespaceData,
      });

  if (fromNamespace === null) {
    return {
      status: "noop",
      activeNamespace: targetNamespace,
      migratedFrom: null,
      record: null,
      sourceCandidates,
    };
  }
  if (!recordMatchesThisIdentity && fromNamespace === targetNamespace) {
    return {
      status: "noop",
      activeNamespace: targetNamespace,
      migratedFrom: null,
      record: null,
      sourceCandidates,
    };
  }

  const lockToNamespace = recordMatchesThisIdentity
    ? initialInspection.record.toNamespace
    : targetNamespace;
  const lockName = `${WEB_STORAGE_MIGRATION_LOCK_PREFIX}${fromNamespace}_${lockToNamespace}`;

  return withMigrationLock(lockName, options.webLocks, async () => {
    assertFenceHealthy(storage);
    const lockedInspection = inspectWebStorageMigrationRecord(storage ?? undefined, {
      targetNamespace: lockToNamespace,
      candidateNamespaces: recordScope.candidateNamespaces,
    });
    if (lockedInspection.status === "corrupt") {
      throw new WebStorageMigrationError(
        "corrupt_migration_record",
        `Refusing storage migration: persisted record is corrupt (${lockedInspection.reason}): ${lockedInspection.detail}`,
      );
    }

    if (lockedInspection.status === "ok") {
      const existing = lockedInspection.record;
      const matchesIdentity =
        sourceCandidates.includes(existing.fromNamespace) &&
        (toStorageVersion <= fromStorageVersion || existing.toNamespace === targetNamespace);
      if (matchesIdentity) {
        if (shouldResumeStorageMigrationForward(existing)) {
          const completed = await completePostCommitStages({
            options,
            storage,
            registry,
            initialRecord: existing,
            nowIso,
          });
          return {
            status: "resumed",
            activeNamespace: completed.toNamespace,
            migratedFrom: completed.fromNamespace,
            record: completed,
            sourceCandidates,
          };
        }
        if (
          isStorageMigrationTerminalComplete(existing) &&
          ((existing.toStorageVersion === toStorageVersion &&
            existing.toNamespace === targetNamespace) ||
            (toStorageVersion <= fromStorageVersion &&
              sourceCandidates.includes(existing.fromNamespace)))
        ) {
          return {
            status: "already_completed",
            activeNamespace: existing.toNamespace,
            migratedFrom: existing.fromNamespace,
            record: existing,
            sourceCandidates,
          };
        }
        if (toStorageVersion <= fromStorageVersion) {
          const rolledBack = await rollbackPreCommitRecord({
            options,
            storage,
            record: existing,
            nowIso,
          });
          return {
            status: "rolled_back",
            activeNamespace: rolledBack.fromNamespace,
            migratedFrom: null,
            record: rolledBack,
            sourceCandidates,
          };
        }
        await cleanupPartialTargetSafely({
          targetNamespace: existing.toNamespace,
          storage,
          destroyNamespaceStorage: options.destroyNamespaceStorage,
          backendDeps: options.backendDeps,
          sessionGeneration: options.sessionGeneration,
        });
      }
    }

    const completed = await executeFullSixStageMigration({
      options,
      storage,
      registry,
      fromNamespace,
      toNamespace: targetNamespace,
      fromStorageVersion,
      toStorageVersion,
      nowIso,
    });
    return {
      status: "migrated",
      activeNamespace: completed.toNamespace,
      migratedFrom: completed.fromNamespace,
      record: completed,
      sourceCandidates,
    };
  });
}

/**
 * Synchronous fast-path check so `WebSyncRuntime.start()` preserves zero-microtask startup timing
 * when no migration record exists and no legacy source namespace is populated.
 */
export function needsWebStorageMigration(
  options: Pick<
    WebStorageMigrationOptions,
    "fromStorageVersion" | "toStorageVersion" | "storage" | "registry" | "hasNamespaceData"
  > & { readonly identity?: WebStorageMigrationOptions["identity"] | undefined },
): boolean {
  const fromStorageVersion = options.fromStorageVersion ?? LEGACY_LOCAL_SYNC_STORAGE_VERSION;
  const toStorageVersion = options.toStorageVersion ?? LOCAL_SYNC_STORAGE_VERSION;
  const storage = resolveMigrationKeyValueStorage(options.storage);
  if (hasAnyWebStorageMigrationRecord(storage ?? undefined)) return true;
  if (toStorageVersion <= fromStorageVersion) return false;
  if (options.hasNamespaceData !== undefined) return true;
  if (!options.identity) return true;

  const registry =
    options.registry !== undefined
      ? options.registry
      : storage
        ? new SyncNamespaceRegistry({ storage })
        : null;
  const known = new Set<string>(
    registry ? registry.listKnownNamespaces().map((item) => item.namespace) : [],
  );
  const activeNs = registry?.getLastActiveNamespace()?.namespace ?? null;
  const candidates = deriveWebSyncNamespaceCandidates(options.identity, fromStorageVersion);
  for (const candidate of candidates) {
    if (candidate === activeNs || known.has(candidate)) {
      return true;
    }
    if (storage !== null && storage.getItem(getSyncClientIdStorageKey(candidate)) !== null) {
      return true;
    }
    if (
      storage !== null &&
      storage.getItem(getWebMirrorExportBaselineNamespaceKey(candidate)) !== null
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Startup coordinator hook invoked by `WebSyncRuntime` before opening any namespace database.
 * Zero-cost no-op when `LOCAL_SYNC_STORAGE_VERSION === LEGACY_LOCAL_SYNC_STORAGE_VERSION` and
 * no migration record exists.
 */
export async function ensureWebStorageMigratedBeforeStart(
  options: WebStorageMigrationOptions,
): Promise<WebStorageMigrationResult> {
  return runWebStorageMigration(options);
}
