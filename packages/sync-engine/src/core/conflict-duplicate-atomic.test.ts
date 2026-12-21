import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncChecksumsRequest,
  type SyncChecksumsResponse,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import {
  createSqliteSyncAdapters,
  initializeSqliteSyncSchema,
  SqliteOutboxStore,
  type SqliteExecutor,
} from "../sqlite-adapter.ts";
import { extractObjectPatchConflictEntries } from "./conflict-resolution-helpers.ts";
import type {
  ApplyEntriesMonotonicResult,
  LocalOutboxStore,
  LocalReplicaStore,
  OutboxMutationRecord,
  OutboxTxContext,
  SyncSearchDocInput,
  SyncSearchEnrichedHit,
  SyncSearchEnrichedQueryOptions,
  SyncSearchIndex,
  SyncTransport,
} from "../types/index.ts";
import { deriveConflictDuplicateIds } from "./conflict-duplicate-projection.ts";
import { settlePushBatch, settlePushResult } from "./rebase.ts";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
} from "../index.ts";

const NS = "ns_conflict_duplicate_atomic";
const WS_ID = asWorkspaceId("ws_test01");
const SPC_A = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const ORIGINAL_DOC = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const CONFLICT_MUT = "mut_conflict_dup_01";
const FOLLOWUP_MUT = "mut_followup_draft_01";
const DEPENDENT_MUT = "mut_dependent_meta_01";
const DRAFT_MARKDOWN = "# Local draft\n\nThis paragraph exists nowhere else.\n";
const SERVER_MARKDOWN = "# Server version\n";
const NOW_MS = 1_764_000_000_000;

function quotaExceededError(): Error {
  const err = new Error("The quota has been exceeded.");
  err.name = "QuotaExceededError";
  return err;
}

function makeDocData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ORIGINAL_DOC,
    workspaceId: WS_ID,
    spaceId: SPC_A,
    kind: "article",
    title: "Original Doc",
    slug: "original-doc",
    dailyDate: null,
    contentMarkdown: SERVER_MARKDOWN,
    contentText: "Server version",
    excerpt: "Server version",
    tags: [],
    sourceMeta: null,
    properties: null,
    version: 3,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

class RecordingSearchIndex implements SyncSearchIndex {
  readonly docs = new Map<string, SyncSearchDocInput>();

  upsertDocuments(docs: readonly SyncSearchDocInput[]): Promise<void> {
    for (const doc of docs) this.docs.set(doc.id, doc);
    return Promise.resolve();
  }

  removeDocuments(docIds: readonly string[]): Promise<void> {
    for (const id of docIds) this.docs.delete(id);
    return Promise.resolve();
  }

  replaceAll(docs: readonly SyncSearchDocInput[]): Promise<void> {
    this.docs.clear();
    return this.upsertDocuments(docs);
  }

  searchEnriched(
    query: string,
    options?: SyncSearchEnrichedQueryOptions,
  ): Promise<SyncSearchEnrichedHit[]> {
    if (options?.signal?.aborted) {
      const err = new Error("Search operation aborted");
      err.name = "AbortError";
      return Promise.reject(err);
    }
    const cleanQuery = query.trim().toLowerCase();
    if (!cleanQuery || (options?.spaceIds !== undefined && options.spaceIds.length === 0)) {
      return Promise.resolve([]);
    }
    const spaceFilter = options?.spaceIds ? new Set(options.spaceIds) : null;
    const limit = Math.max(0, Math.floor(options?.limit ?? 20));
    const hits: SyncSearchEnrichedHit[] = [];
    for (const doc of this.docs.values()) {
      if (hits.length >= limit) break;
      if (spaceFilter && !spaceFilter.has(doc.spaceId)) continue;
      const haystack = `${doc.title}\n${doc.contentText}\n${doc.tags.join(" ")}`.toLowerCase();
      if (!haystack.includes(cleanQuery)) continue;
      hits.push({
        id: doc.id,
        spaceId: doc.spaceId,
        updatedAt: doc.updatedAt,
        score: 1,
        terms: [cleanQuery],
        title: doc.title,
        slug: "",
        kind: "article",
        excerpt: doc.contentText.slice(0, 240),
        tags: [...doc.tags],
      });
    }
    return Promise.resolve(hits);
  }

  clear(): Promise<void> {
    this.docs.clear();
    return Promise.resolve();
  }

  getStats(): Promise<{ readonly docCount: number; readonly estimatedBytes: number }> {
    return Promise.resolve({ docCount: this.docs.size, estimatedBytes: this.docs.size * 64 });
  }
}

function createOfflineTransport(): SyncTransport {
  return {
    push(req: SyncPushRequest): Promise<SyncPushResponse> {
      return Promise.reject(new Error(`Unexpected push with ${req.mutations.length} mutation(s)`));
    },
    pull(req: SyncPullRequest): Promise<SyncPullResponse> {
      return Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        serverInstanceId: "srv_1",
        syncEpoch: "evt_epoch1",
        serverCurrentSeq: req.lastSyncSeq,
        bootstrapStartSeq: null,
        rebootstrapRequired: false,
        rebootstrapReason: null,
        ...(req.mode === "bootstrap_hot" || req.mode === "bootstrap_full"
          ? { bootstrapStartSeq: req.lastSyncSeq }
          : {}),
        scopeHash: "scope_1",
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: req.lastSyncSeq,
      });
    },
    checksums(req: SyncChecksumsRequest): Promise<SyncChecksumsResponse> {
      return Promise.resolve({
        syncEpoch: req.syncEpoch,
        serverCurrentSeq: req.clientSyncSeq,
        stale: false,
        buckets: [],
      });
    },
    uploadBlobChunk(sha256: string, index: number, totalChunks: number) {
      return Promise.resolve({
        sha256,
        chunkIndex: index,
        totalChunks,
        receivedChunks: index + 1,
        complete: index + 1 === totalChunks,
        byteSize: 1,
      });
    },
    getOversizeEntity(): Promise<never> {
      return Promise.reject(new Error("Unexpected getOversizeEntity"));
    },
    uploadAttachment(): Promise<never> {
      return Promise.reject(new Error("Unexpected uploadAttachment"));
    },
  };
}

interface StorePair {
  readonly outbox: LocalOutboxStore;
  readonly replica: LocalReplicaStore;
}

interface AdapterBackend {
  readonly name: string;
  open(): Promise<StorePair>;
  /** Simulates a hard process kill + relaunch over the same durable storage. */
  restart(): Promise<StorePair>;
  dispose(): Promise<void>;
}

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  const executor: SqliteExecutor = {
    exec(sql) {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(executor);
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return executor;
}

function createSqliteBackend(): AdapterBackend {
  const dir = mkdtempSync(join(tmpdir(), "inkade-conflict-dup-"));
  const dbPath = join(dir, "sync.sqlite");
  let db: Database | null = null;
  let adapters: StorePair | null = null;
  const closeActive = (): void => {
    adapters = null;
    if (db) {
      db.close();
      db = null;
    }
  };
  return {
    name: "sqlite",
    async open() {
      closeActive();
      db = new Database(dbPath);
      const executor = createBunSqliteExecutor(db);
      await initializeSqliteSyncSchema(executor);
      const created = createSqliteSyncAdapters(executor);
      adapters = { outbox: created.outbox, replica: created.replica };
      return adapters;
    },
    async restart() {
      return this.open();
    },
    dispose() {
      closeActive();
      rmSync(dir, { recursive: true, force: true });
      return Promise.resolve();
    },
  };
}

function createMemoryBackend(): AdapterBackend {
  const outbox = new MemoryOutboxStore(NS);
  const replica = new MemoryReplicaStore(NS);
  return {
    name: "memory",
    open() {
      return Promise.resolve({ outbox, replica });
    },
    restart() {
      return Promise.resolve({ outbox, replica });
    },
    dispose() {
      return Promise.resolve();
    },
  };
}

const BACKENDS: readonly (() => AdapterBackend)[] = [
  createMemoryBackend,
  createSqliteBackend,
];

const activeBackends: AdapterBackend[] = [];

afterEach(async () => {
  while (activeBackends.length > 0) {
    const backend = activeBackends.pop();
    if (backend) await backend.dispose();
  }
});

async function openBackend(factory: () => AdapterBackend): Promise<AdapterBackend> {
  const backend = factory();
  activeBackends.push(backend);
  await backend.open();
  return backend;
}

function makeConflictRecord(): OutboxMutationRecord {
  return {
    mutationId: CONFLICT_MUT,
    clientId: "cli_test_1",
    clientSeq: 1,
    partitionKey: `doc:${ORIGINAL_DOC}`,
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: ORIGINAL_DOC,
      baseVersion: 2,
      baseContentSha256: sha256Hex("base"),
      contentMarkdown: "stale draft",
      contentSha256: sha256Hex("stale draft"),
      referencedAttachmentIds: [],
    },
    status: "conflict",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    conflictDetail: {
      entityId: ORIGINAL_DOC,
      serverVersion: 3,
      serverContentMarkdown: SERVER_MARKDOWN,
      localContentMarkdown: "stale draft",
      baseVersion: 2,
      reason: "overlapping_changes",
      detectedAt: "2026-01-01T00:00:00.000Z",
    },
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
  };
}

async function seedConflictState(stores: StorePair): Promise<void> {
  await stores.replica.applyEntriesMonotonic([
    {
      key: `document:${ORIGINAL_DOC}`,
      entityType: "document",
      entityId: ORIGINAL_DOC,
      spaceId: SPC_A,
      scopeRootType: "document",
      scopeRootId: ORIGINAL_DOC,
      syncSeq: 7,
      version: 3,
      updatedAt: "2026-01-01T00:00:00.000Z",
      data: makeDocData(),
    },
  ]);
  await stores.outbox.enqueue(makeConflictRecord());
  await stores.outbox.enqueue({
    mutationId: FOLLOWUP_MUT,
    clientId: "cli_test_1",
    clientSeq: 2,
    partitionKey: `doc:${ORIGINAL_DOC}`,
    dependsOn: [CONFLICT_MUT],
    op: {
      op: "prose.patch",
      documentId: ORIGINAL_DOC,
      baseVersion: 2,
      baseContentSha256: sha256Hex("base"),
      contentMarkdown: DRAFT_MARKDOWN,
      contentSha256: sha256Hex(DRAFT_MARKDOWN),
      referencedAttachmentIds: [],
    },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    derivedFromMutationId: CONFLICT_MUT,
    groupId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  });
  await stores.outbox.enqueue({
    mutationId: DEPENDENT_MUT,
    clientId: "cli_test_1",
    clientSeq: 3,
    partitionKey: `doc:${ORIGINAL_DOC}`,
    dependsOn: [FOLLOWUP_MUT],
    op: {
      op: "object.patch",
      entityType: "document",
      entityId: ORIGINAL_DOC,
      patch: { title: "Renamed while offline" },
    },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  });
}

/**
 * Wraps a replica store so every projection write for the duplicate document throws, simulating a
 * storage quota loss that persists until the process is restarted.
 */
function withReplicaProjectionFault(
  store: LocalReplicaStore,
  isTargetEntity: (entityId: string) => boolean,
): LocalReplicaStore {
  return new Proxy(store, {
    get(target, prop, _receiver) {
      if (prop === "applyEntriesMonotonic") {
        return async (
          entries: readonly { readonly entityId: string; readonly key: string }[],
          deletes?: readonly unknown[],
          metaUpdate?: unknown,
        ) => {
          if (entries.some((entry) => isTargetEntity(entry.entityId))) {
            throw quotaExceededError();
          }
          return (
            target.applyEntriesMonotonic as (
              e: readonly unknown[],
              d?: readonly unknown[],
              m?: unknown,
            ) => Promise<ApplyEntriesMonotonicResult>
          )(entries, deletes, metaUpdate);
        };
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** Wraps a search index so every upsert for the duplicate document throws until restart. */
function withSearchProjectionFault(
  index: RecordingSearchIndex,
  duplicateEntityId: () => string,
): SyncSearchIndex {
  return new Proxy(index, {
    get(target, prop, _receiver) {
      if (prop === "upsertDocuments") {
        return (docs: readonly SyncSearchDocInput[]) => {
          if (docs.some((doc) => doc.id === duplicateEntityId())) {
            return Promise.reject(quotaExceededError());
          }
          return target.upsertDocuments(docs);
        };
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

function withTxFault(
  store: LocalOutboxStore,
  decorate: (tx: OutboxTxContext) => OutboxTxContext,
): LocalOutboxStore {
  return new Proxy(store, {
    get(target, prop, _receiver) {
      if (prop === "runAtomicOutboxTx") {
        return (fn: (tx: OutboxTxContext) => Promise<unknown>) =>
          target.runAtomicOutboxTx((tx) => fn(decorate(tx)));
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

function createEngine(stores: StorePair, search: SyncSearchIndex = new RecordingSearchIndex()): SyncEngine {
  return new SyncEngine({
    namespace: NS,
    replicaStore: stores.replica,
    outboxStore: stores.outbox,
    transport: createOfflineTransport(),
    searchIndex: search,
    initialOnline: false,
    now: () => NOW_MS,
  });
}

async function listDocumentCreates(outbox: LocalOutboxStore): Promise<OutboxMutationRecord[]> {
  const all = await outbox.listMutations();
  return all.filter((record) => record.op.op === "object.upsert" && record.op.entityType === "document");
}

async function expectRejected(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  let caught: unknown = null;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toMatch(pattern);
}

async function expectConflictAndDraftIntact(outbox: LocalOutboxStore): Promise<void> {
  const conflict = await outbox.getMutation(CONFLICT_MUT);
  expect(conflict?.status).toBe("conflict");
  const followup = await outbox.getMutation(FOLLOWUP_MUT);
  expect(followup?.op.op).toBe("prose.patch");
  if (followup?.op.op === "prose.patch") {
    expect(followup.op.contentMarkdown).toBe(DRAFT_MARKDOWN);
  }
  expect(await listDocumentCreates(outbox)).toHaveLength(0);
}

for (const backendFactory of BACKENDS) {
  describe(`conflict duplicate-as-new atomicity (${backendFactory().name})`, () => {
    test("quota failure while writing object.upsert(document) keeps the conflict and the latest draft", async () => {
      const backend = await openBackend(backendFactory);
      const stores = await backend.open();
      await seedConflictState(stores);

      const faultyOutbox = withTxFault(stores.outbox, (tx) => ({
        ...tx,
        putMutation: async (record) => {
          if (record.op.op === "object.upsert" && record.op.entityType === "document") {
            throw quotaExceededError();
          }
          await tx.putMutation(record);
        },
      }));
      const engine = createEngine({ outbox: faultyOutbox, replica: stores.replica });

      await expectRejected(engine.resolveConflictDuplicateAsNew(CONFLICT_MUT, {
          spaceId: SPC_A,
          title: "Original Doc — offline copy",
          kind: "article",
        }), /quota/i);

      await expectConflictAndDraftIntact(stores.outbox);

      // A retry on healthy storage produces exactly one duplicate carrying the latest draft.
      const retryEngine = createEngine(stores);
      const record = await retryEngine.resolveConflictDuplicateAsNew(CONFLICT_MUT, {
        spaceId: SPC_A,
        title: "Original Doc — offline copy",
        kind: "article",
      });
      expect(record.op.op).toBe("object.upsert");
      const creates = await listDocumentCreates(stores.outbox);
      expect(creates).toHaveLength(1);
      expect(creates[0]?.mutationId).toBe(record.mutationId);
      if (creates[0]?.op.op === "object.upsert" && creates[0].op.entityType === "document") {
        expect(creates[0].op.payload.contentMarkdown).toBe(DRAFT_MARKDOWN);
        expect(creates[0].op.payload.sourceMeta).toEqual({ duplicateOf: ORIGINAL_DOC });
      }
      expect(await stores.outbox.getMutation(CONFLICT_MUT)).toBeNull();
      expect(await stores.outbox.getMutation(FOLLOWUP_MUT)).toBeNull();

      // Idempotent replay: resolving again must not mint a second copy.
      const replayRecord = await retryEngine.resolveConflictDuplicateAsNew(CONFLICT_MUT, {
        spaceId: SPC_A,
        title: "Original Doc — offline copy",
        kind: "article",
      });
      expect(replayRecord.mutationId).toBe(record.mutationId);
      expect(await listDocumentCreates(stores.outbox)).toHaveLength(1);
    });

    test("read failure inside the transaction leaves the conflict and draft untouched", async () => {
      const backend = await openBackend(backendFactory);
      const stores = await backend.open();
      await seedConflictState(stores);

      const faultyOutbox = withTxFault(stores.outbox, (tx) => ({
        ...tx,
        getAllMutations: () =>
          Promise.reject(new Error("Storage read failed mid-transaction")),
      }));
      const engine = createEngine({ outbox: faultyOutbox, replica: stores.replica });

      await expectRejected(engine.resolveConflictDuplicateAsNew(CONFLICT_MUT, {
          spaceId: SPC_A,
          title: "Copy",
          kind: "article",
        }), /read failed/);

      await expectConflictAndDraftIntact(stores.outbox);
    });

    test("failing to block downstream dependents rolls back the copy and the deletions", async () => {
      const backend = await openBackend(backendFactory);
      const stores = await backend.open();
      await seedConflictState(stores);

      const faultyOutbox = withTxFault(stores.outbox, (tx) => ({
        ...tx,
        putMutation: async (record) => {
          if (record.status === "blocked_by_dependency") {
            throw new Error("Cannot persist blocked dependents");
          }
          await tx.putMutation(record);
        },
      }));
      const engine = createEngine({ outbox: faultyOutbox, replica: stores.replica });

      await expectRejected(engine.resolveConflictDuplicateAsNew(CONFLICT_MUT, {
          spaceId: SPC_A,
          title: "Copy",
          kind: "article",
        }), /blocked dependents/i);

      await expectConflictAndDraftIntact(stores.outbox);
      expect((await stores.outbox.getMutation(DEPENDENT_MUT))?.status).toBe("pending");
    });

    test("failing to delete the conflict record rolls back the newly written copy", async () => {
      const backend = await openBackend(backendFactory);
      const stores = await backend.open();
      await seedConflictState(stores);

      const faultyOutbox = withTxFault(stores.outbox, (tx) => ({
        ...tx,
        deleteMutation: async (id) => {
          if (id === CONFLICT_MUT) throw new Error("Delete failed");
          await tx.deleteMutation(id);
        },
      }));
      const engine = createEngine({ outbox: faultyOutbox, replica: stores.replica });

      await expectRejected(engine.resolveConflictDuplicateAsNew(CONFLICT_MUT, {
          spaceId: SPC_A,
          title: "Copy",
          kind: "article",
        }), /delete failed/i);

      await expectConflictAndDraftIntact(stores.outbox);
      expect((await stores.outbox.getMutation(DEPENDENT_MUT))?.status).toBe("pending");
    });

    test("post-commit projection failure is replayed from the outbox after a hard restart", async () => {
      const backend = await openBackend(backendFactory);
      const stores = await backend.open();
      await seedConflictState(stores);

      const search = new RecordingSearchIndex();
      const faultyReplica = withReplicaProjectionFault(
        stores.replica,
        (entityId) => entityId !== ORIGINAL_DOC,
      );
      const engine = createEngine({ outbox: stores.outbox, replica: faultyReplica }, search);

      // The durable commit succeeded, but the local projection could not be confirmed.
      await expectRejected(engine.resolveConflictDuplicateAsNew(CONFLICT_MUT, {
          spaceId: SPC_A,
          title: "Original Doc — offline copy",
          kind: "article",
        }), /quota/i);

      const creates = await listDocumentCreates(stores.outbox);
      expect(creates).toHaveLength(1);
      expect(await stores.outbox.getMutation(CONFLICT_MUT)).toBeNull();
      const firstCreateOp = creates[0]?.op;
      const duplicateDocId =
        firstCreateOp && firstCreateOp.op !== "prose.patch" ? firstCreateOp.entityId : "";
      expect(
        await stores.replica.getEntity<Record<string, unknown>>("document", duplicateDocId),
      ).toBeNull();
      expect(
        (await stores.replica.getEntity<Record<string, unknown>>("document", ORIGINAL_DOC))?.data
          .contentMarkdown,
      ).toBe(SERVER_MARKDOWN);

      // Hard kill: reopen every store from durable storage, then start a fresh engine.
      const restarted = await backend.restart();
      const restartedSearch = new RecordingSearchIndex();
      const restartedEngine = createEngine(restarted, restartedSearch);
      await restartedEngine.start();

      const duplicate = await restarted.replica.getEntity<Record<string, unknown>>(
        "document",
        duplicateDocId,
      );
      expect(duplicate?.data.contentMarkdown).toBe(DRAFT_MARKDOWN);
      expect(duplicate?.data.title).toBe("Original Doc — offline copy");
      expect(restartedSearch.docs.get(duplicateDocId)?.contentText).toContain(
        "This paragraph exists nowhere else",
      );

      // Still exactly one copy after the restart, and no conflict resurrected.
      expect(await listDocumentCreates(restarted.outbox)).toHaveLength(1);
      expect(await restarted.outbox.getMutation(CONFLICT_MUT)).toBeNull();
      await restartedEngine.stop();
    });
    test("post-commit search-index failure is replayed from the outbox after a hard restart", async () => {
      const backend = await openBackend(backendFactory);
      const stores = await backend.open();
      await seedConflictState(stores);

      const duplicateDocId = deriveConflictDuplicateIds(CONFLICT_MUT).duplicateDocId;
      const search = new RecordingSearchIndex();
      const faultySearch = withSearchProjectionFault(search, () => duplicateDocId);
      const engine = createEngine(stores, faultySearch);

      await expectRejected(
        engine.resolveConflictDuplicateAsNew(CONFLICT_MUT, {
          spaceId: SPC_A,
          title: "Original Doc — offline copy",
          kind: "article",
        }),
        /quota/i,
      );
      expect(await listDocumentCreates(stores.outbox)).toHaveLength(1);
      expect(
        await stores.replica.getEntity<Record<string, unknown>>("document", duplicateDocId),
      ).toBeNull();

      const restarted = await backend.restart();
      const restartedSearch = new RecordingSearchIndex();
      const restartedEngine = createEngine(restarted, restartedSearch);
      await restartedEngine.start();

      expect(
        (await restarted.replica.getEntity<Record<string, unknown>>("document", duplicateDocId))
          ?.data.contentMarkdown,
      ).toBe(DRAFT_MARKDOWN);
      expect(restartedSearch.docs.get(duplicateDocId)?.contentText).toContain(
        "This paragraph exists nowhere else",
      );
      await restartedEngine.stop();
    });
  });
}

describe("sqlite outbox transaction isolation", () => {
  test("concurrent runAtomicOutboxTx calls are strictly serialized: one rollback leaves the other commit intact", async () => {
    const db = new Database(":memory:");
    try {
      const outbox = new SqliteOutboxStore(createBunSqliteExecutor(db));
      await outbox.enqueue(makeConflictRecord());

      let signalRollingBackStarted!: () => void;
      const rollingBackStarted = new Promise<void>((resolve) => {
        signalRollingBackStarted = resolve;
      });

      const rollingBack = outbox
        .runAtomicOutboxTx(async (tx) => {
          await tx.deleteMutation(CONFLICT_MUT);
          await tx.putMutation({ ...makeConflictRecord(), mutationId: "mut_rolled_back" });
          signalRollingBackStarted();
          await Bun.sleep(20);
          throw new Error("first transaction failure");
        })
        .catch((err: unknown) => err);

      await rollingBackStarted;
      const surviving = outbox.runAtomicOutboxTx(async (tx) => {
        await tx.putMutation({ ...makeConflictRecord(), mutationId: "mut_committed" });
      });

      const failure = await rollingBack;
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe("first transaction failure");
      await surviving;

      // The second transaction never joined the first one: its commit survived the rollback.
      expect(await outbox.getMutation("mut_rolled_back")).toBeNull();
      expect(await outbox.getMutation(CONFLICT_MUT)).toEqual(makeConflictRecord());
      expect(await outbox.getMutation("mut_committed")).not.toBeNull();
    } finally {
      db.close();
    }
  });
});

describe("atomic group rollback rebase and cross-group conflict unblock guards", () => {
  test("settlePushBatch re-queues deferred GROUP_ABORTED sibling to pending when LWW peer auto-rebases on VERSION_CONFLICT", async () => {
    const outbox = new MemoryOutboxStore("ns_group_lww_rebase");
    const replica = new MemoryReplicaStore("ns_group_lww_rebase");
    const taskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FC1");
    const projectId = asProjectId("prj_01ARZ3NDEKTSV4RRFFQ69G5FC2");
    const m0: OutboxMutationRecord = {
      mutationId: "mut_grp_rebase_m0",
      clientId: "cli_1",
      clientSeq: 1,
      groupId: "grp_lww_1",
      partitionKey: `task:${taskId}`,
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: taskId,
        payload: { spaceId: SPC_A, title: "Sibling task" },
      },
      status: "in_flight",
      retryCount: 1,
      nextRetryAt: 9_999,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    const m1: OutboxMutationRecord = {
      mutationId: "mut_grp_rebase_m1",
      clientId: "cli_1",
      clientSeq: 2,
      groupId: "grp_lww_1",
      partitionKey: `project:${projectId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "project",
        entityId: projectId,
        expectedVersion: 1,
        patch: { name: "Updated project" },
      },
      status: "in_flight",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    await outbox.enqueue(m0);
    await outbox.enqueue(m1);

    await settlePushBatch({
      replicaStore: replica,
      outboxStore: outbox,
      nowIso: "2026-01-01T00:00:01.000Z",
      entries: [
        {
          mutation: m0,
          result: {
            mutationId: m0.mutationId,
            status: "rejected",
            errorCode: "GROUP_ABORTED",
            errorMessage: "Rolled back by sibling",
          },
          deferredGroupAborted: true,
        },
        {
          mutation: m1,
          result: {
            mutationId: m1.mutationId,
            status: "rejected",
            errorCode: "VERSION_CONFLICT",
            errorMessage: "Stale project version",
          },
          deferredGroupAborted: false,
        },
      ],
    });

    expect(await outbox.listDeadLetters()).toEqual([]);
    const nextM0 = await outbox.getMutation(m0.mutationId);
    const nextM1 = await outbox.getMutation(m1.mutationId);
    expect(nextM0).toMatchObject({
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      lastErrorCode: null,
      lastErrorMessage: null,
    });
    expect(nextM1?.status).toBe("pending");
    expect(nextM1?.op.op === "object.patch" ? nextM1.op.expectedVersion : "wrong").toBeUndefined();
  });

  test("resolveConflictKeepLocal keeps a group sibling blocked when an upstream dependency in another group is blocked_by_dependency", async () => {
    const outbox = new MemoryOutboxStore("ns_cross_group_blocked_dep");
    const replica = new MemoryReplicaStore("ns_cross_group_blocked_dep");
    const taskA = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FC3");
    const taskB = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FC4");
    const conflictDoc = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FC5");

    const upstreamBlocked: OutboxMutationRecord = {
      mutationId: "mut_other_grp_blocked",
      clientId: "cli_1",
      clientSeq: 1,
      groupId: "grp_other",
      partitionKey: `task:${taskA}`,
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: taskA,
        payload: { spaceId: SPC_A, title: "Upstream blocked task" },
      },
      status: "blocked_by_dependency",
      lastErrorCode: "CONFLICT_DISCARDED_DEPENDENCY",
      lastErrorMessage: "Blocked by discarded peer in grp_other",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      conflictDetail: null,
    };
    const siblingBlocked: OutboxMutationRecord = {
      mutationId: "mut_grp_sibling_dep",
      clientId: "cli_1",
      clientSeq: 2,
      groupId: "grp_resolved",
      partitionKey: `task:${taskB}`,
      dependsOn: [upstreamBlocked.mutationId],
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: taskB,
        payload: { spaceId: SPC_A, title: "Sibling depending on upstream blocked" },
      },
      status: "blocked_by_dependency",
      lastErrorCode: "DEPENDENCY_CONFLICT",
      lastErrorMessage: "Blocked by conflicting group mutation mut_grp_conflict_root",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      conflictDetail: null,
    };
    const conflictRoot: OutboxMutationRecord = {
      mutationId: "mut_grp_conflict_root",
      clientId: "cli_1",
      clientSeq: 3,
      groupId: "grp_resolved",
      partitionKey: `doc:${conflictDoc}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: conflictDoc,
        expectedVersion: 1,
        patch: { title: "Local doc title" },
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      conflictDetail: {
        entityId: conflictDoc,
        serverVersion: 2,
        serverContentMarkdown: "",
        localContentMarkdown: "",
        baseVersion: 1,
        reason: "metadata_version_conflict",
        detectedAt: "2026-01-01T00:00:00.000Z",
      },
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    };
    await outbox.enqueue(upstreamBlocked);
    await outbox.enqueue(siblingBlocked);
    await outbox.enqueue(conflictRoot);

    const engine = createEngine({ outbox, replica });
    await engine.resolveConflictKeepLocal(conflictRoot.mutationId);

    const nextSibling = await outbox.getMutation(siblingBlocked.mutationId);
    expect(nextSibling?.status).toBe("blocked_by_dependency");
    expect(nextSibling?.lastErrorCode).toBe("DEPENDENCY_CONFLICT");
  });

  test("settlePushBatch dead-letters non-deferred rejections even in a rebased group and reconciles rejected entity snapshots without wiping cascade-blocked siblings", async () => {
    const outbox = new MemoryOutboxStore("ns_batch_reject_reconcile");
    const replica = new MemoryReplicaStore("ns_batch_reject_reconcile");
    await replica.putMeta({
      key: "primary",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      syncEpoch: "ep_1",
      lastSeq: 5,
      scopeHash: "sc_1",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: null,
      bootstrapCursor: null,
      lastChecksumAt: 1000,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });
    const projectId = asProjectId("prj_01ARZ3NDEKTSV4RRFFQ69G5FD1");
    const rejectedDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FD2");
    const siblingTaskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FD3");

    await replica.applyEntriesMonotonic([
      {
        key: `document:${rejectedDocId}`,
        entityType: "document",
        entityId: rejectedDocId,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: rejectedDocId,
        syncSeq: 5,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: makeDocData({ id: rejectedDocId, title: "Optimistic local title" }),
      },
      {
        key: `task:${siblingTaskId}`,
        entityType: "task",
        entityId: siblingTaskId,
        spaceId: SPC_A,
        scopeRootType: "task",
        scopeRootId: siblingTaskId,
        syncSeq: 5,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { id: siblingTaskId, spaceId: SPC_A, title: "Optimistic sibling task" },
      },
    ]);

    const mRebase: OutboxMutationRecord = {
      mutationId: "mut_mix_rebase",
      clientId: "cli_1",
      clientSeq: 1,
      groupId: "grp_mixed",
      partitionKey: `project:${projectId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "project",
        entityId: projectId,
        expectedVersion: 1,
        patch: { name: "Rebased project" },
      },
      status: "in_flight",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    const mPermReject: OutboxMutationRecord = {
      mutationId: "mut_mix_forbidden",
      clientId: "cli_1",
      clientSeq: 2,
      groupId: "grp_mixed",
      partitionKey: `doc:${rejectedDocId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: rejectedDocId,
        patch: { title: "Forbidden edit" },
      },
      status: "in_flight",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    const mCascadeSibling: OutboxMutationRecord = {
      mutationId: "mut_mix_sibling",
      clientId: "cli_1",
      clientSeq: 3,
      groupId: "grp_mixed",
      partitionKey: `task:${siblingTaskId}`,
      dependsOn: [mPermReject.mutationId],
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: siblingTaskId,
        payload: { spaceId: SPC_A, title: "Optimistic sibling task" },
      },
      status: "in_flight",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    await outbox.enqueue(mRebase);
    await outbox.enqueue(mPermReject);
    await outbox.enqueue(mCascadeSibling);

    await settlePushBatch({
      replicaStore: replica,
      outboxStore: outbox,
      nowIso: "2026-01-01T00:00:02.000Z",
      entries: [
        {
          mutation: mRebase,
          result: {
            mutationId: mRebase.mutationId,
            status: "rejected",
            errorCode: "VERSION_CONFLICT",
          },
          deferredGroupAborted: false,
        },
        {
          mutation: mPermReject,
          result: {
            mutationId: mPermReject.mutationId,
            status: "rejected",
            errorCode: "FORBIDDEN",
          },
          deferredGroupAborted: false,
        },
        {
          mutation: mCascadeSibling,
          result: {
            mutationId: mCascadeSibling.mutationId,
            status: "rejected",
            errorCode: "GROUP_ABORTED",
          },
          deferredGroupAborted: true,
        },
      ],
    });

    // Non-deferred permanent rejection must dead-letter without carrying entity and force checksum repair.
    const dls = await outbox.listDeadLetters();
    expect(dls.map((d) => d.mutationId)).toEqual([mPermReject.mutationId]);
    expect((await replica.getMeta())?.lastChecksumAt).toBeNull();
    // Cascade-blocked sibling must NOT have its local entity wiped by reconcileRejectedReplica.
    expect(await replica.getEntity("task", siblingTaskId)).not.toBeNull();

    // Direct settlePushResult on a non-rebased rejection without entity schedules checksum repair.
    const singleDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FD4");
    const singleMut: OutboxMutationRecord = {
      mutationId: "mut_single_reject",
      clientId: "cli_1",
      clientSeq: 4,
      partitionKey: `doc:${singleDocId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: singleDocId,
        patch: { title: "Local single reject" },
      },
      status: "in_flight",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    await outbox.enqueue(singleMut);
    await replica.putMeta({
      key: "primary",
      syncEpoch: "ep_1",
      lastSeq: 5,
      scopeHash: "scope_1",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 5,
      bootstrapCursor: null,
      lastChecksumAt: 12345,
      lastPullAt: 1000,
      lastPushAt: 1000,
      serverInstanceId: "srv_1",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: 1,
    });
    await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: singleMut,
      result: {
        mutationId: singleMut.mutationId,
        status: "rejected",
        errorCode: "FORBIDDEN",
      },
      nowIso: "2026-01-01T00:00:03.000Z",
    });
    expect((await outbox.listDeadLetters()).some((d) => d.mutationId === singleMut.mutationId)).toBe(true);
    expect((await replica.getMeta())?.lastChecksumAt).toBeNull();
  });

  test("resolveConflictKeepLocal releases a 3-node same-group DEPENDENCY_CONFLICT chain A -> B -> C while keeping dead-letter or discarded blockers paused", async () => {
    const docA = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FE1");
    const taskB = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FE2");
    const taskC = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FE3");
    const taskD = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FE4");

    const buildChain = () => {
      const mutA: OutboxMutationRecord = {
        mutationId: "mut_chain_a",
        clientId: "cli_1",
        clientSeq: 1,
        groupId: "grp_chain",
        partitionKey: `doc:${docA}`,
        dependsOn: [],
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: docA,
          expectedVersion: 1,
          patch: { title: "Local A" },
        },
        status: "conflict",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        conflictDetail: {
          entityId: docA,
          serverVersion: 2,
          serverContentMarkdown: "",
          localContentMarkdown: "",
          baseVersion: 1,
          reason: "metadata_version_conflict",
          detectedAt: "2026-01-01T00:00:00.000Z",
        },
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
      };
      const mutB: OutboxMutationRecord = {
        mutationId: "mut_chain_b",
        clientId: "cli_1",
        clientSeq: 2,
        groupId: "grp_chain",
        partitionKey: `task:${taskB}`,
        dependsOn: [mutA.mutationId],
        op: { op: "object.upsert", entityType: "task", entityId: taskB, payload: { spaceId: SPC_A, title: "B" } },
        status: "blocked_by_dependency",
        lastErrorCode: "DEPENDENCY_CONFLICT",
        lastErrorMessage: "Blocked by conflict A",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        conflictDetail: null,
      };
      const mutC: OutboxMutationRecord = {
        mutationId: "mut_chain_c",
        clientId: "cli_1",
        clientSeq: 3,
        groupId: "grp_chain",
        partitionKey: `task:${taskC}`,
        dependsOn: [mutB.mutationId],
        op: { op: "object.upsert", entityType: "task", entityId: taskC, payload: { spaceId: SPC_A, title: "C" } },
        status: "blocked_by_dependency",
        lastErrorCode: "DEPENDENCY_CONFLICT",
        lastErrorMessage: "Blocked by conflict A via B",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        conflictDetail: null,
      };
      return { mutA, mutB, mutC };
    };

    // Case 1: clean chain A -> B -> C releases both B and C to pending.
    {
      const outbox = new MemoryOutboxStore("ns_chain_release");
      const replica = new MemoryReplicaStore("ns_chain_release");
      const { mutA, mutB, mutC } = buildChain();
      await outbox.enqueue(mutC);
      await outbox.enqueue(mutB);
      await outbox.enqueue(mutA);
      const engine = createEngine({ outbox, replica });
      await engine.resolveConflictKeepLocal(mutA.mutationId);
      const nextB = await outbox.getMutation(mutB.mutationId);
      const nextC = await outbox.getMutation(mutC.mutationId);
      expect(nextB?.status).toBe("pending");
      expect(nextB?.lastErrorCode).toBeNull();
      expect(nextC?.status).toBe("pending");
      expect(nextC?.lastErrorCode).toBeNull();
    }

    // Case 2: dead letter in the same group keeps B and C blocked.
    {
      const outbox = new MemoryOutboxStore("ns_chain_dlq");
      const replica = new MemoryReplicaStore("ns_chain_dlq");
      const { mutA, mutB, mutC } = buildChain();
      await outbox.enqueue(mutA);
      await outbox.enqueue(mutB);
      await outbox.enqueue(mutC);
      await outbox.runAtomicOutboxTx((tx) =>
        tx.putDeadLetter({
          mutationId: "mut_chain_dlq",
          clientId: "cli_1",
          clientSeq: 0,
          groupId: "grp_chain",
          partitionKey: `task:${taskD}`,
          dependsOn: [],
          op: { op: "object.upsert", entityType: "task", entityId: taskD, payload: { spaceId: SPC_A, title: "DLQ" } },
          errorCode: "FORBIDDEN",
          errorMessage: "denied",
          failedAt: "2026-01-01T00:00:00.000Z",
          retryable: false,
          derivedFromMutationId: null,
        }),
      );
      const engine = createEngine({ outbox, replica });
      await engine.resolveConflictKeepLocal(mutA.mutationId);
      expect((await outbox.getMutation(mutB.mutationId))?.status).toBe("blocked_by_dependency");
      expect((await outbox.getMutation(mutC.mutationId))?.status).toBe("blocked_by_dependency");
    }

    // Case 3: upstream CONFLICT_DISCARDED_DEPENDENCY on B keeps B and C blocked even in the same group.
    {
      const outbox = new MemoryOutboxStore("ns_chain_discarded");
      const replica = new MemoryReplicaStore("ns_chain_discarded");
      const { mutA, mutB, mutC } = buildChain();
      const mutD: OutboxMutationRecord = {
        mutationId: "mut_chain_d",
        clientId: "cli_1",
        clientSeq: 0,
        groupId: "grp_chain",
        partitionKey: `task:${taskD}`,
        dependsOn: [],
        op: { op: "object.upsert", entityType: "task", entityId: taskD, payload: { spaceId: SPC_A, title: "Discarded" } },
        status: "blocked_by_dependency",
        lastErrorCode: "CONFLICT_DISCARDED_DEPENDENCY",
        lastErrorMessage: "Discarded upstream",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        conflictDetail: null,
      };
      await outbox.enqueue(mutD);
      await outbox.enqueue(mutA);
      await outbox.enqueue({ ...mutB, dependsOn: [mutA.mutationId, mutD.mutationId] });
      await outbox.enqueue(mutC);
      const engine = createEngine({ outbox, replica });
      await engine.resolveConflictKeepLocal(mutA.mutationId);
      expect((await outbox.getMutation(mutB.mutationId))?.status).toBe("blocked_by_dependency");
      expect((await outbox.getMutation(mutC.mutationId))?.status).toBe("blocked_by_dependency");
    }
  });

  test("extractObjectPatchConflictEntries covers document pinned/serverEntity and task JSON scalar/expectedVersion filtering", () => {
    const docId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5CF1");
    const taskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5CF2");
    const baseConflict: OutboxMutationRecord = {
      mutationId: "mut_conf_entries_1",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: `doc:${docId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: docId,
        expectedVersion: 1,
        patch: { pinned: true },
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: {
        entityId: docId,
        baseVersion: 1,
        serverVersion: 2,
        reason: "metadata_version_conflict",
        serverContentMarkdown: "",
        localContentMarkdown: "",
        detectedAt: "2026-01-01T00:00:00.000Z",
        serverEntity: { title: "Server Title", pinned: false },
      },
    };
    expect(extractObjectPatchConflictEntries(baseConflict)).toEqual([
      { field: "title", localValue: "Server Title", serverValue: "Server Title" },
      { field: "pinned", localValue: true, serverValue: false },
    ]);
    expect(
      extractObjectPatchConflictEntries({
        ...baseConflict,
        mutationId: "mut_conf_entries_2",
        partitionKey: `task:${taskId}`,
        op: {
          op: "object.patch",
          entityType: "task",
          entityId: taskId,
          patch: { tags: ["a", "b"], expectedVersion: 2 },
        },
        conflictDetail: {
          ...baseConflict.conflictDetail!,
          serverEntity: { tags: ["a"] },
        },
      }),
    ).toEqual([{ field: "tags", localValue: '["a","b"]', serverValue: '["a"]' }]);
  });
});
