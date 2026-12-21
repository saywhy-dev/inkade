import {
  computeSyncNamespaceId,
  ignoreExpectedError,
  sha256Hex,
  type WorkspaceId,
} from "@inkade/core";
import type { StorageMigrationCounts } from "@inkade/core/worker-safe";
import {
  computeSyncNamespace,
  type LocalOutboxStore,
  type LocalPendingBlobRecord,
  type LocalReplicaStore,
  type OutboxMutationRecord,
  type SqliteExecutor,
} from "@inkade/sync-engine";
import {
  DEFAULT_IDB_BLOB_DB_PREFIX,
  DEFAULT_OPFS_BLOB_DIR,
  destroyBrowserNamespaceStorage,
  isQuotaExceededError,
  validateExternalBlobSegment,
  type KeyValueStorageLike,
  type OpfsDirectoryHandleLike,
  type WaSqliteBackendDependencies,
} from "@inkade/sync-engine/browser";
import { checkSqliteIntegrity, ensureSqliteSyncSchema } from "@inkade/sync-engine/sqlite-adapter";
import {
  copyWebMirrorExportBaselineBetweenNamespaces,
  getWebMirrorExportBaselineNamespaceKey,
  removeWebMirrorExportBaselineForNamespace,
} from "../web-mirror-export-baseline-keys.ts";
import {
  countProtectedDraftEntries,
  getSyncClientIdStorageKey,
  isProtectedStorageKey,
  listStorageKeys,
  WebStorageMigrationError,
} from "./web-storage-migration-guard.ts";

export interface WebStorageMigrationNamespaceIdentity {
  readonly serverInstanceId?: string | null | undefined;
  readonly serverOrigin: string;
  readonly workspaceId: WorkspaceId;
  readonly principalId: string;
}

export interface WebStorageMigrationNamespaceHandle {
  readonly namespace: string;
  readonly outboxStore: LocalOutboxStore;
  readonly replicaStore: LocalReplicaStore;
  readonly executor?: SqliteExecutor | null | undefined;
  close(): Promise<void>;
}

export interface SidecarBlobCopyResult {
  readonly sourceChecksums: Readonly<Record<string, string>>;
  readonly targetChecksums: Readonly<Record<string, string>>;
  readonly copiedRefs: ReadonlyMap<string, string>;
}

export interface CopyNamespaceSnapshotResult {
  readonly counts: StorageMigrationCounts;
  readonly checksums: Readonly<Record<string, string>>;
  readonly clientIdHash: string | null;
  readonly sourceClientId: string | null;
  readonly sourceExportBaselineRaw: string | null;
  readonly sourceMutations: readonly OutboxMutationRecord[];
  readonly sourceBlobs: readonly LocalPendingBlobRecord[];
  readonly sidecar: SidecarBlobCopyResult;
}

const IDB_BLOB_STORE_NAME = "blobs" as const;

interface IterableDirectoryHandle {
  entries?(): AsyncIterable<readonly [string, unknown]> | Iterable<readonly [string, unknown]>;
  values?(): AsyncIterable<unknown> | Iterable<unknown>;
}

function isNotFoundError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "name" in err && err.name === "NotFoundError";
}

function toTypedMigrationError(
  err: unknown,
  fallbackCode: WebStorageMigrationError["code"],
  context: string,
  fromNamespace: string,
  toNamespace: string,
): WebStorageMigrationError {
  if (err instanceof WebStorageMigrationError) return err;
  if (isQuotaExceededError(err)) {
    return new WebStorageMigrationError(
      "quota_exceeded",
      `${context} failed due to storage quota exceeded: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err, fromNamespace, toNamespace },
    );
  }
  return new WebStorageMigrationError(
    fallbackCode,
    `${context} failed: ${err instanceof Error ? err.message : String(err)}`,
    { cause: err, fromNamespace, toNamespace },
  );
}

/**
 * Derives both historical v3 namespace hash variants (DEC-3):
 * - 32-hex `computeSyncNamespaceId(serverIdentity, workspaceId, principalId, storageVersion)`
 * - 24-hex `computeSyncNamespace({ ..., storageVersion })` (embed/fallback format)
 */
export function deriveWebSyncNamespaceCandidates(
  identity: WebStorageMigrationNamespaceIdentity,
  storageVersion: number,
): readonly string[] {
  const serverIdentity =
    identity.serverInstanceId !== undefined &&
    identity.serverInstanceId !== null &&
    identity.serverInstanceId.trim().length > 0
      ? identity.serverInstanceId
      : identity.serverOrigin;
  const hex32 = computeSyncNamespaceId(
    serverIdentity,
    identity.workspaceId,
    identity.principalId,
    storageVersion,
  );
  const hex24 = computeSyncNamespace({
    serverInstanceId: identity.serverInstanceId ?? null,
    serverOrigin: identity.serverOrigin,
    workspaceId: identity.workspaceId,
    principalId: identity.principalId,
    storageVersion,
  });
  return hex32 === hex24 ? [hex32] : [hex32, hex24];
}

async function listOpfsEntryNames(
  dir: OpfsDirectoryHandleLike & IterableDirectoryHandle,
  fallbackNames: readonly string[],
): Promise<readonly string[]> {
  const names = new Set<string>();
  if (typeof dir.entries === "function") {
    for await (const [name] of dir.entries()) {
      if (typeof name === "string" && name.length > 0) names.add(name);
    }
    return [...names].sort();
  }
  if (typeof dir.values === "function") {
    for await (const handle of dir.values()) {
      if (
        typeof handle === "object" &&
        handle !== null &&
        "name" in handle &&
        typeof handle.name === "string" &&
        handle.name.length > 0
      ) {
        names.add(handle.name);
      }
    }
    return [...names].sort();
  }
  for (const name of fallbackNames) {
    if (name.length > 0) names.add(name);
  }
  return [...names].sort();
}

async function writeOpfsBytes(
  dir: OpfsDirectoryHandleLike,
  filename: string,
  bytes: Uint8Array,
): Promise<void> {
  const fileHandle = await dir.getFileHandle(filename, { create: true });
  if (typeof fileHandle.createWritable === "function") {
    const writable = await fileHandle.createWritable({ keepExistingData: false });
    try {
      const payload = new Uint8Array(bytes.byteLength);
      payload.set(bytes);
      await writable.write(payload);
      await writable.close();
      return;
    } catch (err) {
      if (typeof writable.abort === "function") {
        await writable.abort(err).catch((abortErr) => {
          ignoreExpectedError(abortErr, "cleanup_best_effort");
        });
      }
      throw err;
    }
  }
  if (typeof fileHandle.createSyncAccessHandle === "function") {
    const accessHandle = await fileHandle.createSyncAccessHandle();
    try {
      await accessHandle.truncate(0);
      await accessHandle.write(bytes, { at: 0 });
      await accessHandle.flush();
      return;
    } finally {
      await accessHandle.close();
    }
  }
  throw new Error(`OPFS file handle "${filename}" is not writable`);
}

function collectSidecarNamesFromRefs(
  refs: readonly string[],
  expectedPrefix: string,
): string[] {
  const out: string[] = [];
  for (const ref of refs) {
    if (!ref.startsWith(expectedPrefix)) continue;
    const name = ref.slice(expectedPrefix.length);
    if (name && !name.includes("/") && !name.includes("\\")) {
      out.push(name);
    }
  }
  return out;
}

async function listBlobStorageRefsFromSource(source: WebStorageMigrationNamespaceHandle): Promise<string[]> {
  if (!source.executor) return [];
  await ensureSqliteSyncSchema(source.executor);
  const rows = await source.executor.all<{ readonly blob_storage_ref: string | null }>(
    "SELECT blob_storage_ref FROM local_pending_blobs WHERE blob_storage_ref IS NOT NULL",
  );
  return rows
    .map((row) => row.blob_storage_ref)
    .filter((ref): ref is string => typeof ref === "string" && ref.length > 0);
}

async function copyOpfsSidecarBlobs(args: {
  readonly opfsRoot: OpfsDirectoryHandleLike;
  readonly fromNamespace: string;
  readonly toNamespace: string;
  readonly sourceRefs: readonly string[];
  readonly sourceChecksums: Record<string, string>;
  readonly targetChecksums: Record<string, string>;
  readonly copiedRefs: Map<string, string>;
}): Promise<void> {
  const safeFrom = validateExternalBlobSegment("namespace", args.fromNamespace);
  const safeTo = validateExternalBlobSegment("namespace", args.toNamespace);
  let baseDir: OpfsDirectoryHandleLike;
  let fromDir: OpfsDirectoryHandleLike;
  try {
    baseDir = await args.opfsRoot.getDirectoryHandle(DEFAULT_OPFS_BLOB_DIR, { create: false });
    fromDir = await baseDir.getDirectoryHandle(safeFrom, { create: false });
  } catch (err) {
    if (isNotFoundError(err)) return;
    throw err;
  }
  const fallbackNames = collectSidecarNamesFromRefs(
    args.sourceRefs,
    `opfs:${DEFAULT_OPFS_BLOB_DIR}/${safeFrom}/`,
  );
  const names = await listOpfsEntryNames(fromDir, fallbackNames);
  if (names.length === 0) return;

  const toDir = await baseDir.getDirectoryHandle(safeTo, { create: true });
  for (const name of names) {
    const fileHandle = await fromDir.getFileHandle(name, { create: false });
    const bytes = new Uint8Array(await (await fileHandle.getFile()).arrayBuffer());
    const srcHash = sha256Hex(bytes);
    args.sourceChecksums[`sidecar:opfs:${name}`] = srcHash;

    await writeOpfsBytes(toDir, name, bytes);
    const copiedHandle = await toDir.getFileHandle(name, { create: false });
    const copiedBytes = new Uint8Array(await (await copiedHandle.getFile()).arrayBuffer());
    args.targetChecksums[`sidecar:opfs:${name}`] = sha256Hex(copiedBytes);

    args.copiedRefs.set(
      `opfs:${DEFAULT_OPFS_BLOB_DIR}/${safeFrom}/${name}`,
      `opfs:${DEFAULT_OPFS_BLOB_DIR}/${safeTo}/${name}`,
    );
  }
}

function idbRequest<T>(req: IDBRequest<T>, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error(`IndexedDB request failed: ${label}`));
  });
}

function openIdbBlobDb(idbFactory: IDBFactory, dbName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idbFactory.open(dbName, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_BLOB_STORE_NAME)) {
        req.result.createObjectStore(IDB_BLOB_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error(`Failed opening IndexedDB "${dbName}"`));
    req.onblocked = () => reject(new Error(`Opening IndexedDB "${dbName}" was blocked`));
  });
}

async function doesIdbDatabaseExist(
  idbFactory: IDBFactory,
  dbName: string,
  hasRefHint: boolean,
): Promise<boolean> {
  if (typeof idbFactory.databases === "function") {
    try {
      const list = await idbFactory.databases();
      return list.some((entry) => entry.name === dbName);
    } catch (err) {
      ignoreExpectedError(err, "unsupported_platform");
    }
  }
  return hasRefHint;
}

function coerceIdbBytes(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return new Uint8Array(raw);
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return null;
}

async function copyIdbSidecarBlobs(args: {
  readonly idbFactory: IDBFactory;
  readonly fromNamespace: string;
  readonly toNamespace: string;
  readonly sourceRefs: readonly string[];
  readonly sourceChecksums: Record<string, string>;
  readonly targetChecksums: Record<string, string>;
  readonly copiedRefs: Map<string, string>;
}): Promise<void> {
  const safeFrom = validateExternalBlobSegment("namespace", args.fromNamespace);
  const safeTo = validateExternalBlobSegment("namespace", args.toNamespace);
  const fromDbName = `${DEFAULT_IDB_BLOB_DB_PREFIX}${safeFrom}`;
  const toDbName = `${DEFAULT_IDB_BLOB_DB_PREFIX}${safeTo}`;
  const hasRefHint = args.sourceRefs.some((ref) => ref.startsWith(`idb:${safeFrom}/`));
  if (!(await doesIdbDatabaseExist(args.idbFactory, fromDbName, hasRefHint))) {
    return;
  }

  const fromDb = await openIdbBlobDb(args.idbFactory, fromDbName);
  const entries: Array<{ readonly key: string; readonly bytes: Uint8Array }> = [];
  try {
    const tx = fromDb.transaction(IDB_BLOB_STORE_NAME, "readonly");
    const store = tx.objectStore(IDB_BLOB_STORE_NAME);
    const keys = await idbRequest(store.getAllKeys(), `getAllKeys(${fromDbName})`);
    for (const rawKey of keys) {
      if (typeof rawKey !== "string") continue;
      const rawVal: unknown = await idbRequest(store.get(rawKey), `get(${rawKey})`);
      const bytes = coerceIdbBytes(rawVal);
      if (!bytes) {
        throw new Error(`Invalid IDB sidecar blob payload for "${fromDbName}/${rawKey}"`);
      }
      entries.push({ key: rawKey, bytes });
    }
  } finally {
    fromDb.close();
  }
  if (entries.length === 0) return;

  const toDb = await openIdbBlobDb(args.idbFactory, toDbName);
  try {
    for (const entry of entries) {
      args.sourceChecksums[`sidecar:idb:${entry.key}`] = sha256Hex(entry.bytes);
      const writeTx = toDb.transaction(IDB_BLOB_STORE_NAME, "readwrite");
      await idbRequest(
        writeTx.objectStore(IDB_BLOB_STORE_NAME).put(new Uint8Array(entry.bytes), entry.key),
        `put(${entry.key})`,
      );
      const readTx = toDb.transaction(IDB_BLOB_STORE_NAME, "readonly");
      const copied = coerceIdbBytes(
        await idbRequest(readTx.objectStore(IDB_BLOB_STORE_NAME).get(entry.key), `verify(${entry.key})`),
      );
      if (!copied) {
        throw new Error(`Failed reading back copied IDB sidecar blob "${toDbName}/${entry.key}"`);
      }
      args.targetChecksums[`sidecar:idb:${entry.key}`] = sha256Hex(copied);
      args.copiedRefs.set(`idb:${safeFrom}/${entry.key}`, `idb:${safeTo}/${entry.key}`);
    }
  } finally {
    toDb.close();
  }
}

interface RawPendingBlobRow {
  readonly attachment_id: string;
  readonly document_id: string | null;
  readonly filename: string;
  readonly mime_type: string;
  readonly byte_size: number;
  readonly sha256: string;
  readonly bytes_blob: Uint8Array;
  readonly status: string;
  readonly created_at: string;
  readonly orphaned_at: string | null;
  readonly last_error: string | null;
  readonly blob_storage_ref: string | null;
}

async function copyPendingBlobRows(args: {
  readonly source: WebStorageMigrationNamespaceHandle;
  readonly target: WebStorageMigrationNamespaceHandle;
  readonly copiedRefs: ReadonlyMap<string, string>;
  readonly checksums: Record<string, string>;
}): Promise<readonly LocalPendingBlobRecord[]> {
  const { source, target, copiedRefs, checksums } = args;
  const sourceBlobs = await source.outboxStore.listPendingBlobs();
  if (source.executor && target.executor) {
    await ensureSqliteSyncSchema(source.executor);
    await ensureSqliteSyncSchema(target.executor);
    const rawRows = await source.executor.all<RawPendingBlobRow>(
      `SELECT attachment_id, document_id, filename, mime_type, byte_size, sha256,
              bytes_blob, status, created_at, orphaned_at, last_error, blob_storage_ref
       FROM local_pending_blobs
       ORDER BY created_at ASC, attachment_id ASC`,
    );
    const copiedRawIds = new Set<string>();
    for (const row of rawRows) {
      const targetRef = row.blob_storage_ref ? copiedRefs.get(row.blob_storage_ref) : undefined;
      if (targetRef) {
        await target.executor.run(
          `INSERT INTO local_pending_blobs (
             attachment_id, document_id, filename, mime_type, byte_size, sha256,
             bytes_blob, status, created_at, orphaned_at, last_error, blob_storage_ref
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(attachment_id) DO UPDATE SET
             document_id = excluded.document_id,
             filename = excluded.filename,
             mime_type = excluded.mime_type,
             byte_size = excluded.byte_size,
             sha256 = excluded.sha256,
             bytes_blob = excluded.bytes_blob,
             status = excluded.status,
             created_at = excluded.created_at,
             orphaned_at = excluded.orphaned_at,
             last_error = excluded.last_error,
             blob_storage_ref = excluded.blob_storage_ref`,
          [
            row.attachment_id,
            row.document_id,
            row.filename,
            row.mime_type,
            row.byte_size,
            row.sha256,
            new Uint8Array(0),
            row.status,
            row.created_at,
            row.orphaned_at,
            row.last_error,
            targetRef,
          ],
        );
        copiedRawIds.add(row.attachment_id);
      }
    }
    for (const blob of sourceBlobs) {
      checksums[`blob:${blob.attachmentId}`] = sha256Hex(blob.bytes);
      if (copiedRawIds.has(blob.attachmentId)) continue;
      if ((await target.outboxStore.getPendingBlob(blob.attachmentId)) === null) {
        await target.outboxStore.putPendingBlob(blob);
      }
    }
    return sourceBlobs;
  }

  for (const blob of sourceBlobs) {
    checksums[`blob:${blob.attachmentId}`] = sha256Hex(blob.bytes);
    if ((await target.outboxStore.getPendingBlob(blob.attachmentId)) === null) {
      await target.outboxStore.putPendingBlob(blob);
    }
  }
  return sourceBlobs;
}

async function copyNextClientSeqMeta(
  source: WebStorageMigrationNamespaceHandle,
  target: WebStorageMigrationNamespaceHandle,
  maxClientSeq: number,
): Promise<void> {
  if (!target.executor) return;
  await ensureSqliteSyncSchema(target.executor);
  let sourceNext = maxClientSeq;
  if (source.executor) {
    await ensureSqliteSyncSchema(source.executor);
    const metaRows = await source.executor.all<{
      readonly key: string;
      readonly value_text: string;
    }>("SELECT key, value_text FROM local_outbox_meta");
    for (const row of metaRows) {
      if (row.key === "client_seq") {
        const parsed = Number(row.value_text);
        if (Number.isSafeInteger(parsed) && parsed > sourceNext) sourceNext = parsed;
        continue;
      }
      await target.executor.run(
        `INSERT INTO local_outbox_meta (key, value_text) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text`,
        [row.key, row.value_text],
      );
    }
  }
  const existingRow = await target.executor.get<{ readonly value_text: string }>(
    "SELECT value_text FROM local_outbox_meta WHERE key = 'client_seq'",
  );
  const existingVal = existingRow ? Number(existingRow.value_text) : 0;
  const finalVal = Math.max(sourceNext, Number.isSafeInteger(existingVal) ? existingVal : 0);
  if (finalVal > 0) {
    await target.executor.run(
      `INSERT INTO local_outbox_meta (key, value_text) VALUES ('client_seq', ?)
       ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text`,
      [String(finalVal)],
    );
  }
}

export async function copyNamespaceDataPreservingSource(args: {
  readonly source: WebStorageMigrationNamespaceHandle;
  readonly target: WebStorageMigrationNamespaceHandle;
  readonly storage: KeyValueStorageLike | null;
  readonly opfsRoot?: OpfsDirectoryHandleLike | null | undefined;
  readonly idbFactory?: IDBFactory | null | undefined;
}): Promise<CopyNamespaceSnapshotResult> {
  const { source, target, storage } = args;
  const fromNs = source.namespace;
  const toNs = target.namespace;
  try {
    const [mutations, deadLetters, aliases, mergeReviews, diagnostics, sourceRefs] =
      await Promise.all([
        source.outboxStore.listMutations(),
        source.outboxStore.listDeadLetters(),
        source.outboxStore.listAliases(),
        source.outboxStore.listMergeReviews(),
        source.outboxStore.listDiagnostics(),
        listBlobStorageRefsFromSource(source),
      ]);

    const sourceSidecarChecksums: Record<string, string> = {};
    const targetSidecarChecksums: Record<string, string> = {};
    const copiedRefs = new Map<string, string>();
    if (args.opfsRoot) {
      await copyOpfsSidecarBlobs({
        opfsRoot: args.opfsRoot,
        fromNamespace: fromNs,
        toNamespace: toNs,
        sourceRefs,
        sourceChecksums: sourceSidecarChecksums,
        targetChecksums: targetSidecarChecksums,
        copiedRefs,
      });
    }
    if (args.idbFactory) {
      await copyIdbSidecarBlobs({
        idbFactory: args.idbFactory,
        fromNamespace: fromNs,
        toNamespace: toNs,
        sourceRefs,
        sourceChecksums: sourceSidecarChecksums,
        targetChecksums: targetSidecarChecksums,
        copiedRefs,
      });
    }

    let maxClientSeq = 0;
    await target.outboxStore.runAtomicOutboxTx(async (tx) => {
      const existingMutationIds = new Set((await tx.getAllMutations()).map((m) => m.mutationId));
      for (const mutation of mutations) {
        if (mutation.clientSeq > maxClientSeq) maxClientSeq = mutation.clientSeq;
        if (!existingMutationIds.has(mutation.mutationId)) {
          await tx.putMutation(mutation);
        }
      }
      for (const deadLetter of deadLetters) {
        if (deadLetter.clientSeq > maxClientSeq) maxClientSeq = deadLetter.clientSeq;
        await tx.putDeadLetter(deadLetter);
      }
      for (const alias of aliases) {
        await tx.putAlias(alias.entityType, alias.clientEntityId, alias.canonicalEntityId);
      }
      for (const review of mergeReviews) {
        await tx.putMergeReview(review);
      }
    });
    await copyNextClientSeqMeta(source, target, maxClientSeq);

    const existingDiagnostics = new Set(
      (await target.outboxStore.listDiagnostics()).map((entry) => entry.id),
    );
    for (let i = diagnostics.length - 1; i >= 0; i -= 1) {
      const entry = diagnostics[i];
      if (entry && !existingDiagnostics.has(entry.id)) {
        await target.outboxStore.appendDiagnostic(entry);
      }
    }

    const checksums: Record<string, string> = { ...targetSidecarChecksums };
    const sourceBlobs = await copyPendingBlobRows({ source, target, copiedRefs, checksums });

    const outboxManifest = mutations.map((m) => `${m.mutationId}:${m.clientId}:${m.clientSeq}`);
    checksums["outbox_manifest"] = sha256Hex(JSON.stringify(outboxManifest));

    // Verbatim clientId copy — NEVER regenerate so mid-ack replays preserve server idempotency.
    const sourceClientId = storage?.getItem(getSyncClientIdStorageKey(fromNs)) ?? null;
    let clientIdHash: string | null = null;
    if (storage && sourceClientId !== null && sourceClientId.trim().length > 0) {
      storage.setItem(getSyncClientIdStorageKey(toNs), sourceClientId);
      clientIdHash = sha256Hex(sourceClientId);
    }

    const baselineCopy = copyWebMirrorExportBaselineBetweenNamespaces(fromNs, toNs, storage);
    if (baselineCopy.copied && baselineCopy.rawValue !== null) {
      checksums["export_baseline"] = sha256Hex(baselineCopy.rawValue);
    }

    const counts: StorageMigrationCounts = {
      outbox: mutations.length,
      deadLetters: deadLetters.length,
      pendingBlobs: sourceBlobs.length,
      aliases: aliases.length,
      drafts: countProtectedDraftEntries(storage),
    };

    return {
      counts,
      checksums,
      clientIdHash,
      sourceClientId,
      sourceExportBaselineRaw: baselineCopy.rawValue,
      sourceMutations: mutations,
      sourceBlobs,
      sidecar: {
        sourceChecksums: sourceSidecarChecksums,
        targetChecksums: targetSidecarChecksums,
        copiedRefs,
      },
    };
  } catch (err) {
    throw toTypedMigrationError(err, "migration_aborted", "Stage 2 copy", fromNs, toNs);
  }
}

export async function reconcileCopiedNamespace(args: {
  readonly target: WebStorageMigrationNamespaceHandle;
  readonly storage: KeyValueStorageLike | null;
  readonly snapshot: CopyNamespaceSnapshotResult;
  readonly fromNamespace: string;
}): Promise<Readonly<Record<string, string>>> {
  const { target, storage, snapshot, fromNamespace } = args;
  const toNs = target.namespace;
  const fail = (detail: string): never => {
    throw new WebStorageMigrationError("reconciliation_failed", detail, {
      fromNamespace,
      toNamespace: toNs,
    });
  };

  const [targetMutations, targetDeadLetters, targetBlobs, targetAliases] = await Promise.all([
    target.outboxStore.listMutations(),
    target.outboxStore.listDeadLetters(),
    target.outboxStore.listPendingBlobs(),
    target.outboxStore.listAliases(),
  ]);

  if (targetMutations.length !== snapshot.counts.outbox) {
    fail(`Outbox count mismatch (${targetMutations.length} !== ${snapshot.counts.outbox})`);
  }
  const targetById = new Map(targetMutations.map((m) => [m.mutationId, m]));
  for (const srcMut of snapshot.sourceMutations) {
    const tgtMut = targetById.get(srcMut.mutationId);
    if (!tgtMut || tgtMut.clientSeq !== srcMut.clientSeq || tgtMut.clientId !== srcMut.clientId) {
      fail(`Outbox identity/seq mismatch for mutation "${srcMut.mutationId}"`);
    }
  }
  if (targetDeadLetters.length !== snapshot.counts.deadLetters) {
    fail(`Dead-letter count mismatch (${targetDeadLetters.length} !== ${snapshot.counts.deadLetters})`);
  }
  if (targetBlobs.length !== snapshot.counts.pendingBlobs) {
    fail(`Pending-blob count mismatch (${targetBlobs.length} !== ${snapshot.counts.pendingBlobs})`);
  }
  if (targetAliases.length !== snapshot.counts.aliases) {
    fail(`Alias count mismatch (${targetAliases.length} !== ${snapshot.counts.aliases})`);
  }
  const currentDraftCount = countProtectedDraftEntries(storage);
  if (currentDraftCount !== snapshot.counts.drafts) {
    fail(`Draft count mismatch (${currentDraftCount} !== ${snapshot.counts.drafts})`);
  }

  const targetBlobById = new Map(targetBlobs.map((blob) => [blob.attachmentId, blob]));
  for (const srcBlob of snapshot.sourceBlobs) {
    const tgtBlob = targetBlobById.get(srcBlob.attachmentId);
    if (!tgtBlob) {
      throw new WebStorageMigrationError(
        "reconciliation_failed",
        `Missing copied pending blob "${srcBlob.attachmentId}"`,
        { fromNamespace, toNamespace: toNs },
      );
    }
    const srcHash = sha256Hex(srcBlob.bytes);
    const tgtHash = sha256Hex(tgtBlob.bytes);
    if (srcHash !== tgtHash) {
      fail(`Pending blob SHA-256 mismatch for "${srcBlob.attachmentId}"`);
    }
  }

  for (const [key, srcHash] of Object.entries(snapshot.sidecar.sourceChecksums)) {
    if (snapshot.sidecar.targetChecksums[key] !== srcHash) {
      fail(`Sidecar blob SHA-256 mismatch for "${key}"`);
    }
  }

  if (snapshot.clientIdHash !== null) {
    const targetClientId = storage?.getItem(getSyncClientIdStorageKey(toNs)) ?? null;
    if (
      targetClientId === null ||
      targetClientId !== snapshot.sourceClientId ||
      sha256Hex(targetClientId) !== snapshot.clientIdHash
    ) {
      fail("Copied clientId SHA-256 or byte equality mismatch");
    }
  }

  if (snapshot.sourceExportBaselineRaw !== null) {
    const targetBaseline = storage?.getItem(getWebMirrorExportBaselineNamespaceKey(toNs)) ?? null;
    if (targetBaseline !== snapshot.sourceExportBaselineRaw) {
      fail("Copied markdown export baseline mismatch");
    }
  }

  const finalChecksums: Record<string, string> = { ...snapshot.checksums };
  if (target.executor) {
    const integrity = await checkSqliteIntegrity(target.executor);
    if (!integrity.ok) {
      fail(`SQLite PRAGMA integrity_check failed: ${integrity.messages.join("; ")}`);
    }
    finalChecksums["integrity_check"] = "ok";
  } else {
    finalChecksums["integrity_check"] = "ok";
  }
  return finalChecksums;
}

export async function verifyTargetReadableStrict(args: {
  readonly target: WebStorageMigrationNamespaceHandle;
  readonly storage: KeyValueStorageLike | null;
  readonly expectedCounts: StorageMigrationCounts;
  readonly expectedChecksums: Readonly<Record<string, string>>;
  readonly expectedClientIdHash: string | null;
  readonly fromNamespace: string;
}): Promise<void> {
  const { target, storage, expectedCounts, expectedChecksums, expectedClientIdHash, fromNamespace } = args;
  const toNs = target.namespace;
  const fail = (detail: string): never => {
    throw new WebStorageMigrationError("verification_failed", detail, {
      fromNamespace,
      toNamespace: toNs,
    });
  };
  try {
    if (target.executor) {
      const integrity = await checkSqliteIntegrity(target.executor);
      if (!integrity.ok) {
        fail(`Target PRAGMA integrity_check failed: ${integrity.messages.join("; ")}`);
      }
    }
    const meta = await target.replicaStore.getMeta();
    if (meta !== null && typeof meta !== "object") {
      fail("Target replica meta is invalid");
    }
    const [mutations, deadLetters, aliases, blobs] = await Promise.all([
      target.outboxStore.listMutations(),
      target.outboxStore.listDeadLetters(),
      target.outboxStore.listAliases(),
      target.outboxStore.listPendingBlobs(),
    ]);
    if (mutations.length < expectedCounts.outbox) {
      fail(`Target outbox shrunk after commit (${mutations.length} < ${expectedCounts.outbox})`);
    }
    for (const mut of mutations) {
      if (!mut.mutationId || !mut.clientId || !Number.isSafeInteger(mut.clientSeq)) {
        fail(`Target outbox contains malformed mutation "${mut.mutationId}"`);
      }
    }
    if (deadLetters.length < expectedCounts.deadLetters) {
      fail(`Target dead letters shrunk (${deadLetters.length} < ${expectedCounts.deadLetters})`);
    }
    if (aliases.length < expectedCounts.aliases) {
      fail(`Target aliases shrunk (${aliases.length} < ${expectedCounts.aliases})`);
    }
    if (blobs.length < expectedCounts.pendingBlobs) {
      fail(`Target pending blobs shrunk (${blobs.length} < ${expectedCounts.pendingBlobs})`);
    }
    for (const blob of blobs) {
      const expectedHash = expectedChecksums[`blob:${blob.attachmentId}`];
      if (expectedHash && sha256Hex(blob.bytes) !== expectedHash) {
        fail(`Target pending blob "${blob.attachmentId}" failed SHA-256 verification`);
      }
    }
    if (expectedClientIdHash !== null) {
      const clientId = storage?.getItem(getSyncClientIdStorageKey(toNs)) ?? null;
      if (!clientId || sha256Hex(clientId) !== expectedClientIdHash) {
        fail("Target clientId missing or hash mismatch");
      }
    }
    const expectedBaselineHash = expectedChecksums["export_baseline"];
    if (expectedBaselineHash) {
      const rawBaseline = storage?.getItem(getWebMirrorExportBaselineNamespaceKey(toNs)) ?? null;
      if (rawBaseline === null || sha256Hex(rawBaseline) !== expectedBaselineHash) {
        fail("Target export baseline missing or hash mismatch");
      }
    }
    const currentDrafts = countProtectedDraftEntries(storage);
    if (currentDrafts < expectedCounts.drafts) {
      fail(`Protected draft count dropped (${currentDrafts} < ${expectedCounts.drafts})`);
    }
  } catch (err) {
    throw toTypedMigrationError(err, "verification_failed", "Stage 5 verify", fromNamespace, toNs);
  }
}

function removeNonProtectedNamespaceSidecarKeys(
  namespace: string,
  storage: KeyValueStorageLike | null,
): void {
  if (!storage) return;
  const clientIdKey = getSyncClientIdStorageKey(namespace);
  if (storage.getItem(clientIdKey) !== null) {
    storage.removeItem(clientIdKey);
  }
  removeWebMirrorExportBaselineForNamespace(namespace, storage);
  const needle = `:${namespace}`;
  for (const key of listStorageKeys(storage)) {
    if (isProtectedStorageKey(key)) continue;
    if (key.startsWith("inkade:sync:") && (key.endsWith(needle) || key.includes(`${needle}:`))) {
      storage.removeItem(key);
    }
  }
}

export async function destroyNamespacePhysicalResources(args: {
  readonly namespace: string;
  readonly storage: KeyValueStorageLike | null;
  readonly sessionGeneration?: number | undefined;
  readonly destroyNamespaceStorage?: ((namespace: string) => Promise<void>) | undefined;
  readonly backendDeps?: WaSqliteBackendDependencies | undefined;
  readonly clearClientAndBaselineKeys: boolean;
}): Promise<void> {
  if (args.destroyNamespaceStorage) {
    await args.destroyNamespaceStorage(args.namespace);
  } else {
    const result = await destroyBrowserNamespaceStorage(
      args.namespace,
      args.sessionGeneration ?? 1,
      args.backendDeps,
    );
    if (!result.ok) {
      throw new Error(
        result.errors.length > 0
          ? result.errors.join("; ")
          : `Failed destroying storage for namespace "${args.namespace}"`,
      );
    }
  }
  if (args.clearClientAndBaselineKeys) {
    removeNonProtectedNamespaceSidecarKeys(args.namespace, args.storage);
  }
}
