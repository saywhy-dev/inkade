import { sha256Hex } from "@inkade/core/clipper-lite";
import {
  isStorageMigrationTerminalComplete,
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  parseStorageMigrationRecord,
  serializeStorageMigrationRecord,
  shouldResumeStorageMigrationForward,
  STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
  type StorageMigrationRecord,
  type StorageMigrationSurface,
} from "@inkade/core/worker-safe";
import { isQuotaExceededError } from "../core/quota.ts";
import type { ExternalBlobStorage, SqliteExecutor } from "../types/index.ts";
import { ensureSqliteSyncSchema } from "./schema.ts";
import {
  cleanupPartialTargetState,
  clearTargetOutboxTables,
  copyPendingBlobsAndSidecars,
  copySimpleTablesInTx,
  reconcileTargetAgainstSource,
  SyncStorageMigrationError,
  verifyTargetStrictlyV4,
  type SyncStorageMigrationErrorCode,
} from "./storage-migration-io.ts";
import { runInSqliteTransaction } from "./tx.ts";

export { SyncStorageMigrationError, type SyncStorageMigrationErrorCode };

export type SyncStorageMigrationStageHookEvent =
  | "after_prepare"
  | "after_copy"
  | "after_reconcile"
  | "after_commit_record"
  | "after_pointer_switch"
  | "after_verify"
  | "after_cleanup";

export interface SyncStorageMigrationPointerStore {
  readRecord(): Promise<string | null>;
  writeRecord(serialized: string): Promise<void>;
  readActiveNamespace(): Promise<string | null>;
  writeActiveNamespace(namespace: string): Promise<void>;
  readWriterGeneration(): Promise<number>;
  writeWriterGeneration(generation: number): Promise<void>;
}

export interface DiscoverSyncSourceNamespacesInput {
  readonly serverIdentity: string;
  readonly workspaceId: string;
  readonly principalId: string;
  readonly storageVersion?: number | undefined;
}

export interface RunSyncSqliteStorageMigrationInput {
  readonly surface?: StorageMigrationSurface | undefined;
  readonly fromNamespace: string;
  readonly toNamespace: string;
  readonly fromStorageVersion?: number | undefined;
  readonly toStorageVersion?: number | undefined;
  readonly sourceExecutor: SqliteExecutor;
  readonly targetExecutor: SqliteExecutor;
  readonly sourceBlobStorage?: ExternalBlobStorage | undefined;
  readonly targetBlobStorage?: ExternalBlobStorage | undefined;
  readonly pointerStore: SyncStorageMigrationPointerStore;
  readonly clientId?: string | null | undefined;
  readonly expectedWriterGeneration?: number | undefined;
  readonly withLock?: (<T>(fn: () => Promise<T>) => Promise<T>) | undefined;
  readonly cleanupSource?: ((fromNamespace: string) => Promise<void>) | undefined;
  readonly cleanupPartialTarget?: ((toNamespace: string) => Promise<void>) | undefined;
  readonly onStage?: ((stage: SyncStorageMigrationStageHookEvent) => Promise<void> | void) | undefined;
  readonly nowIso?: (() => string) | undefined;
}

export interface SyncSqliteStorageMigrationResult {
  readonly status: "migrated" | "resumed_completed" | "already_completed";
  readonly record: StorageMigrationRecord;
  readonly activeNamespace: string;
  readonly writerGeneration: number;
}

type MigrationLockFn = <T>(fn: () => Promise<T>) => Promise<T>;

const lockChainsByKey = new Map<string, Promise<void>>();

function runWithKeyedMutex<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = lockChainsByKey.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  lockChainsByKey.set(key, settled);
  return next.finally(() => {
    if (lockChainsByKey.get(key) === settled) {
      lockChainsByKey.delete(key);
    }
  });
}

/**
 * Returns both legacy v3 namespace hashes for DEC-3 discovery:
 * 32-hex canonical (`computeSyncNamespaceId`) and 24-hex legacy engine (`computeSyncNamespace`).
 */
export function discoverSyncStorageSourceNamespaces(
  input: DiscoverSyncSourceNamespacesInput,
): readonly string[] {
  const storageVersion = input.storageVersion ?? LEGACY_LOCAL_SYNC_STORAGE_VERSION;
  const trimmed = input.serverIdentity.trim();
  const normalizedIdentity = trimmed.toLowerCase().replace(/\/+$/, "");
  const ns32 = sha256Hex(
    `${normalizedIdentity}|${input.workspaceId}|${input.principalId}|v${storageVersion}`,
  ).slice(0, 32);
  const ns24 = sha256Hex(
    `${storageVersion}|${trimmed}|${input.workspaceId}|${input.principalId}`,
  ).slice(0, 24);
  return ns32 === ns24 ? [ns32] : [ns32, ns24];
}

export async function assertSyncStorageWriterCurrent(params: {
  readonly pointerStore: SyncStorageMigrationPointerStore;
  readonly expectedGeneration: number;
  readonly expectedNamespace?: string | undefined;
}): Promise<void> {
  const currentGeneration = await params.pointerStore.readWriterGeneration();
  if (currentGeneration !== params.expectedGeneration) {
    throw new SyncStorageMigrationError(
      "STALE_WRITER",
      `Writer generation ${params.expectedGeneration} is stale (current ${currentGeneration})`,
    );
  }
  if (params.expectedNamespace !== undefined) {
    const active = await params.pointerStore.readActiveNamespace();
    if (active !== params.expectedNamespace) {
      throw new SyncStorageMigrationError(
        "STALE_WRITER",
        `Active namespace "${String(active)}" no longer matches writer namespace "${params.expectedNamespace}"`,
      );
    }
  }
}

function buildRecord(
  base: StorageMigrationRecord,
  patch: Partial<StorageMigrationRecord>,
): StorageMigrationRecord {
  return { ...base, ...patch };
}

async function writeRecord(
  pointerStore: SyncStorageMigrationPointerStore,
  record: StorageMigrationRecord,
): Promise<void> {
  await pointerStore.writeRecord(serializeStorageMigrationRecord(record));
}

async function resumeForwardFromRecord(params: {
  readonly record: StorageMigrationRecord;
  readonly input: RunSyncSqliteStorageMigrationInput;
  readonly nowIso: () => string;
  readonly writerGeneration: number;
}): Promise<SyncSqliteStorageMigrationResult> {
  let current = params.record;
  const active = await params.input.pointerStore.readActiveNamespace();
  if (active !== current.toNamespace) {
    await params.input.pointerStore.writeActiveNamespace(current.toNamespace);
    await params.input.onStage?.("after_pointer_switch");
  }
  if (current.phase === "committed") {
    await verifyTargetStrictlyV4(params.input.targetExecutor, params.input.targetBlobStorage);
    current = buildRecord(current, {
      phase: "verified",
      updatedAt: params.nowIso(),
      completedAt: null,
      lastError: null,
    });
    await writeRecord(params.input.pointerStore, current);
    await params.input.onStage?.("after_verify");
  }
  if (params.input.cleanupSource) {
    await params.input.cleanupSource(current.fromNamespace);
  }
  await params.input.onStage?.("after_cleanup");
  const completedAt = params.nowIso();
  current = buildRecord(current, {
    phase: "completed",
    updatedAt: completedAt,
    completedAt,
    lastError: null,
  });
  await writeRecord(params.input.pointerStore, current);
  return {
    status: "resumed_completed",
    record: current,
    activeNamespace: current.toNamespace,
    writerGeneration: params.writerGeneration,
  };
}

/**
 * Six-stage one-way SQLite + sidecar blob storage migrator (`v3 -> v4`).
 * Keeps pre-commit failures recoverable on v3 and always resumes post-commit crashes forward.
 */
export async function runSyncSqliteStorageMigration(
  input: RunSyncSqliteStorageMigrationInput,
): Promise<SyncSqliteStorageMigrationResult> {
  const fromStorageVersion = input.fromStorageVersion ?? LEGACY_LOCAL_SYNC_STORAGE_VERSION;
  const toStorageVersion =
    input.toStorageVersion ??
    LOCAL_SYNC_STORAGE_VERSION + (fromStorageVersion >= LOCAL_SYNC_STORAGE_VERSION ? 1 : 0);
  if (input.fromNamespace === input.toNamespace) {
    throw new SyncStorageMigrationError(
      "MIGRATION_STEP_FAILED",
      `Refusing self-migration for identical namespace "${input.fromNamespace}"`,
    );
  }
  if (input.sourceExecutor === input.targetExecutor) {
    throw new SyncStorageMigrationError(
      "MIGRATION_STEP_FAILED",
      "Refusing migration when sourceExecutor and targetExecutor reference the same handle",
    );
  }
  if (toStorageVersion <= fromStorageVersion) {
    throw new SyncStorageMigrationError(
      "MIGRATION_STEP_FAILED",
      `Invalid storage migration version range: ${fromStorageVersion} -> ${toStorageVersion}`,
    );
  }

  const lockKey = `${input.fromNamespace}->${input.toNamespace}`;
  const withLock: MigrationLockFn =
    input.withLock ?? ((fn) => runWithKeyedMutex(lockKey, fn));
  const nowIso = input.nowIso ?? (() => new Date().toISOString());
  const surface = input.surface ?? "sync_engine";

  return withLock(async () => {
    const existingRaw = await input.pointerStore.readRecord();
    const existingParsed = parseStorageMigrationRecord(existingRaw);
    if (existingParsed && !existingParsed.ok) {
      throw new SyncStorageMigrationError(
        "CORRUPT_MIGRATION_RECORD",
        `Corrupt storage migration record: ${existingParsed.detail}`,
      );
    }

    const currentGeneration = await input.pointerStore.readWriterGeneration();
    if (
      input.expectedWriterGeneration !== undefined &&
      currentGeneration !== input.expectedWriterGeneration
    ) {
      throw new SyncStorageMigrationError(
        "STALE_WRITER",
        `Expected writerGeneration ${input.expectedWriterGeneration}, found ${currentGeneration}`,
      );
    }
    if (existingParsed?.ok) {
      const existing = existingParsed.value;
      if (
        existing.fromNamespace !== input.fromNamespace ||
        existing.toNamespace !== input.toNamespace
      ) {
        throw new SyncStorageMigrationError(
          "MIGRATION_STEP_FAILED",
          `Existing migration record (${existing.fromNamespace}->${existing.toNamespace}) does not match requested migration (${input.fromNamespace}->${input.toNamespace})`,
        );
      }
      if (isStorageMigrationTerminalComplete(existing)) {
        return {
          status: "already_completed",
          record: existing,
          activeNamespace: existing.toNamespace,
          writerGeneration: currentGeneration,
        };
      }
      if (shouldResumeStorageMigrationForward(existing)) {
        return resumeForwardFromRecord({
          record: existing,
          input,
          nowIso,
          writerGeneration: currentGeneration,
        });
      }
    }

    // Stage 1: Single-writer isolation (advance writerGeneration before copying).
    const nextGeneration = currentGeneration + 1;
    await input.pointerStore.writeWriterGeneration(nextGeneration);
    const startedAt = nowIso();
    let record: StorageMigrationRecord = {
      schemaVersion: STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
      surface,
      fromStorageVersion,
      toStorageVersion,
      fromNamespace: input.fromNamespace,
      toNamespace: input.toNamespace,
      phase: "preparing",
      startedAt,
      updatedAt: startedAt,
      committedAt: null,
      completedAt: null,
      checksums: {},
      counts: { outbox: 0, deadLetters: 0, pendingBlobs: 0, aliases: 0, drafts: 0 },
      clientIdHash: null,
      lastError: null,
    };
    await writeRecord(input.pointerStore, record);
    await input.onStage?.("after_prepare");

    const copiedTargetRefs: string[] = [];
    let reconciled: Awaited<ReturnType<typeof reconcileTargetAgainstSource>>;

    try {
      // Stage 2: Copy all canonical outbox tables & sidecar blobs while leaving v3 untouched.
      record = buildRecord(record, { phase: "copying", updatedAt: nowIso() });
      await writeRecord(input.pointerStore, record);
      await ensureSqliteSyncSchema(input.sourceExecutor);
      await ensureSqliteSyncSchema(input.targetExecutor);
      await clearTargetOutboxTables(input.targetExecutor);

      await runInSqliteTransaction(input.targetExecutor, (tx) =>
        copySimpleTablesInTx(input.sourceExecutor, tx),
      );
      const blobChecksums = await copyPendingBlobsAndSidecars({
        source: input.sourceExecutor,
        target: input.targetExecutor,
        toNamespace: input.toNamespace,
        sourceBlobStorage: input.sourceBlobStorage,
        targetBlobStorage: input.targetBlobStorage,
        copiedTargetRefs,
      });
      await input.onStage?.("after_copy");

      // Stage 3: Reconcile row counts, blob SHA-256, clientIdHash, and SQLite integrity.
      record = buildRecord(record, { phase: "reconciling", updatedAt: nowIso() });
      await writeRecord(input.pointerStore, record);
      reconciled = await reconcileTargetAgainstSource({
        source: input.sourceExecutor,
        target: input.targetExecutor,
        targetBlobStorage: input.targetBlobStorage,
        expectedBlobChecksums: blobChecksums,
        expectedClientId: input.clientId ?? null,
      });
      await input.onStage?.("after_reconcile");
    } catch (err) {
      await cleanupPartialTargetState({
        targetExecutor: input.targetExecutor,
        targetBlobStorage: input.targetBlobStorage,
        copiedTargetRefs,
        toNamespace: input.toNamespace,
        cleanupPartialTarget: input.cleanupPartialTarget,
      });
      const message = err instanceof Error ? err.message : String(err);
      record = buildRecord(record, {
        phase: "aborted",
        updatedAt: nowIso(),
        committedAt: null,
        completedAt: null,
        lastError: message,
      });
      await writeRecord(input.pointerStore, record);
      if (isQuotaExceededError(err)) {
        throw new SyncStorageMigrationError("QUOTA_EXCEEDED", message, err);
      }
      if (err instanceof SyncStorageMigrationError) throw err;
      throw new SyncStorageMigrationError("MIGRATION_STEP_FAILED", message, err);
    }

    // Stage 4: Persist committed record BEFORE atomic active-namespace pointer switch.
    const committedAt = nowIso();
    record = buildRecord(record, {
      phase: "committed",
      updatedAt: committedAt,
      committedAt,
      completedAt: null,
      checksums: reconciled.checksums,
      counts: reconciled.counts,
      clientIdHash: reconciled.clientIdHash,
      lastError: null,
    });
    await writeRecord(input.pointerStore, record);
    await input.onStage?.("after_commit_record");

    await input.pointerStore.writeActiveNamespace(input.toNamespace);
    await input.onStage?.("after_pointer_switch");

    // Stage 5: Strict v4 readability verification.
    try {
      await verifyTargetStrictlyV4(input.targetExecutor, input.targetBlobStorage);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      record = buildRecord(record, { updatedAt: nowIso(), lastError: message });
      await writeRecord(input.pointerStore, record);
      if (err instanceof SyncStorageMigrationError) throw err;
      throw new SyncStorageMigrationError("STRICT_VERIFY_FAILED", message, err);
    }
    record = buildRecord(record, {
      phase: "verified",
      updatedAt: nowIso(),
      completedAt: null,
      lastError: null,
    });
    await writeRecord(input.pointerStore, record);
    await input.onStage?.("after_verify");

    // Stage 6: Clean up v3 source only after Stage 5 succeeded.
    if (input.cleanupSource) {
      await input.cleanupSource(input.fromNamespace);
    }
    await input.onStage?.("after_cleanup");

    const completedAt = nowIso();
    record = buildRecord(record, {
      phase: "completed",
      updatedAt: completedAt,
      completedAt,
      lastError: null,
    });
    await writeRecord(input.pointerStore, record);

    return {
      status: "migrated",
      record,
      activeNamespace: input.toNamespace,
      writerGeneration: nextGeneration,
    };
  });
}
