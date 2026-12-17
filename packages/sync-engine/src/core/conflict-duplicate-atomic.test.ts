import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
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
import type {
  ApplyEntriesMonotonicResult,
  LocalOutboxStore,
  LocalReplicaStore,
  OutboxMutationRecord,
  OutboxTxContext,
  SyncSearchDocInput,
  SyncSearchEnrichedHit,
  SyncSearchEnrichedQueryOptions,
  SyncSearchHit,
  SyncSearchIndex,
  SyncTransport,
} from "../types/index.ts";
import { deriveConflictDuplicateIds } from "./conflict-duplicate-projection.ts";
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

  search(_query: string): Promise<SyncSearchHit[]> {
    return Promise.resolve([]);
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

  exportChunks(): Promise<readonly string[]> {
    return Promise.resolve([JSON.stringify([...this.docs.values()])]);
  }

  importChunks(_chunks: readonly string[]): Promise<void> {
    return Promise.resolve();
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
        protocolVersion: 3,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        serverInstanceId: "srv_1",
        syncEpoch: "evt_epoch1",
        serverCurrentSeq: req.lastSyncSeq,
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
