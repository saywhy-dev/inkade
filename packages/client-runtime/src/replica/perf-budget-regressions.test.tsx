import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import React, { act, useEffect, useState } from "react";
import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentRecord,
  type DocumentSummary,
  type EntityCommentRecord,
  type OutlineNode,
  type Space,
  type SyncPullResponse,
  type SyncPushResponse,
} from "@inkade/core";
import { PROTOCOL_LITE_MANIFEST_HASH } from "@inkade/core/protocol-lite";
import {
  MemoryOutboxStore,
  SingleTabLeaderElector,
  SyncEngine,
  type ReplicaSyncMeta,
  type StoredSyncEntity,
  type SyncTransport,
} from "@inkade/sync-engine";
import {
  initializeSqliteSyncSchema,
  SqliteFtsSearchIndex,
  SqliteReplicaStore,
  type SqliteBatchResult,
  type SqliteBatchStatement,
  type SqliteExecutor,
  type SqliteStatementResult,
} from "@inkade/sync-engine/sqlite-adapter";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { createInkadeClient } from "@inkade/sdk";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  FIXED_TEST_ISO,
  jsonResponse,
  makeTestDocument,
  makeTestTask,
  waitForCondition,
} from "../test-helpers/index.ts";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import {
  useInkadeBacklinks,
  useInkadeDocument,
  useInkadeEntityComments,
  useInkadeOutlineNodes,
  useInkadeRelatedDocuments,
  useInkadeRevisions,
  useInkadeSpaces,
} from "../queries/index.ts";
import {
  isRealtimeReplicaFresh,
  SyncEngineProvider,
  useOptionalSyncEngine,
  type SyncEngineContextValue,
} from "../sync-provider.tsx";
import { hydrateQueryClientFromReplica } from "./replica-hydrate.ts";
import { buildReplicaEntityRecord } from "./replica-readers.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomElementLike {
  remove(): void;
}
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: {
    readonly body: { appendChild(node: unknown): void };
    createElement(tag: string): JsdomElementLike;
  };
  close(): void;
}
interface JsdomInstance {
  readonly window: JsdomWindowLike;
}
type JsdomConstructor = new (html: string, options: { readonly url: string }) => JsdomInstance;

const uiRequire = createRequire(resolve(import.meta.dirname, "../../../ui/package.json"));
const { JSDOM } = uiRequire(["jsdom"].join("")) as { readonly JSDOM: JsdomConstructor };
const { createRoot } = uiRequire(["react-dom", "client"].join("/")) as {
  readonly createRoot: CreateRootFn;
};

const DOM_KEYS = [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "Node",
  "MutationObserver",
  "Event",
  "CustomEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
const cleanups: Array<() => Promise<void> | void> = [];
const activeClients: QueryClient[] = [];
const activeDbs: Database[] = [];
let activeDom: JsdomInstance | null = null;

function installDom(): JsdomInstance {
  if (activeDom) return activeDom;
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://127.0.0.1/" });
  for (const key of DOM_KEYS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key === "window" ? dom.window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  activeDom = dom;
  return dom;
}

function mountInDom(element: React.ReactNode): { readonly unmount: () => void } {
  const dom = installDom();
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function makeQueryClient(): QueryClient {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity, staleTime: 15_000 },
      mutations: { retry: false },
    },
  });
  activeClients.push(qc);
  return qc;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
  while (activeClients.length > 0) activeClients.pop()?.clear();
  while (activeDbs.length > 0) activeDbs.pop()?.close();
  if (activeDom) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    activeDom.window.close();
    activeDom = null;
    for (const key of DOM_KEYS) {
      const prev = savedDescriptors.get(key);
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    }
    savedDescriptors.clear();
  }
});

type ExecutorRpcKind =
  | "tx_begin"
  | "tx_commit"
  | "tx_rollback"
  | "tx_batch"
  | "batch"
  | "exec"
  | "run"
  | "get"
  | "all";

interface ExecutorRpcRecord {
  readonly kind: ExecutorRpcKind;
  readonly statementCount: number;
  readonly hasReads: boolean;
}

interface CountingSqliteExecutor extends SqliteExecutor {
  resetCalls(): void;
  getCalls(): readonly ExecutorRpcRecord[];
  getReadRpcCount(): number;
}

function executeStatementOnBunDb(db: Database, stmt: SqliteBatchStatement): SqliteBatchResult {
  const kind = stmt.kind ?? "run";
  switch (kind) {
    case "exec":
      db.exec(stmt.sql);
      return {};
    case "run": {
      const compiled = db.query(stmt.sql);
      const res =
        stmt.params && stmt.params.length > 0
          ? compiled.run(...(stmt.params as never[]))
          : compiled.run();
      return {
        changes: res.changes,
        lastInsertRowid: res.lastInsertRowid,
      };
    }
    case "get": {
      const compiled = db.query<Record<string, unknown>, never[]>(stmt.sql);
      const row =
        (stmt.params && stmt.params.length > 0
          ? compiled.get(...(stmt.params as never[]))
          : compiled.get()) ?? null;
      return { row };
    }
    case "all": {
      const compiled = db.query<Record<string, unknown>, never[]>(stmt.sql);
      const rows =
        stmt.params && stmt.params.length > 0
          ? compiled.all(...(stmt.params as never[]))
          : compiled.all();
      return { rows };
    }
  }
}

function createCountingBunSqliteExecutor(db: Database): CountingSqliteExecutor {
  const calls: ExecutorRpcRecord[] = [];
  let inTx = false;

  const runDirectExec = (sql: string): void => {
    calls.push({ kind: "exec", statementCount: 1, hasReads: false });
    db.exec(sql);
  };

  const runDirectRun = (sql: string, params?: readonly unknown[]): SqliteStatementResult => {
    calls.push({ kind: "run", statementCount: 1, hasReads: false });
    const compiled = db.query(sql);
    const res = params && params.length > 0 ? compiled.run(...(params as never[])) : compiled.run();
    return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
  };

  const runDirectGet = <T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): T | null => {
    calls.push({ kind: "get", statementCount: 1, hasReads: true });
    const compiled = db.query<T, never[]>(sql);
    return (params && params.length > 0 ? compiled.get(...(params as never[])) : compiled.get()) ?? null;
  };

  const runDirectAll = <T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): T[] => {
    calls.push({ kind: "all", statementCount: 1, hasReads: true });
    const compiled = db.query<T, never[]>(sql);
    return params && params.length > 0 ? compiled.all(...(params as never[])) : compiled.all();
  };

  const runBatchStatements = (
    statements: readonly SqliteBatchStatement[],
    isTxBound: boolean,
  ): SqliteBatchResult[] => {
    const hasReads = statements.some((s) => s.kind === "get" || s.kind === "all");
    calls.push({
      kind: isTxBound ? "tx_batch" : "batch",
      statementCount: statements.length,
      hasReads,
    });
    const out: SqliteBatchResult[] = [];
    for (const stmt of statements) {
      out.push(executeStatementOnBunDb(db, stmt));
    }
    return out;
  };

  const txHandle: SqliteExecutor = {
    exec: runDirectExec,
    run: runDirectRun,
    get: runDirectGet,
    all: runDirectAll,
    batch(statements) {
      return Promise.resolve(runBatchStatements(statements, true));
    },
  };

  return {
    exec: runDirectExec,
    run: runDirectRun,
    get: runDirectGet,
    all: runDirectAll,
    batch(statements) {
      if (statements.length === 0) return Promise.resolve([]);
      if (inTx) {
        return Promise.resolve(runBatchStatements(statements, true));
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        const res = runBatchStatements(statements, false);
        db.exec("COMMIT");
        return Promise.resolve(res);
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
      if (inTx) {
        throw new Error("Nested transaction attempted inside active transaction");
      }
      inTx = true;
      calls.push({ kind: "tx_begin", statementCount: 1, hasReads: false });
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(txHandle);
        calls.push({ kind: "tx_commit", statementCount: 1, hasReads: false });
        db.exec("COMMIT");
        return result;
      } catch (err) {
        calls.push({ kind: "tx_rollback", statementCount: 1, hasReads: false });
        db.exec("ROLLBACK");
        throw err;
      } finally {
        inTx = false;
      }
    },
    resetCalls() {
      calls.length = 0;
    },
    getCalls() {
      return [...calls];
    },
    getReadRpcCount() {
      return calls.filter((c) => c.hasReads).length;
    },
  };
}

function readyMeta(lastSeq: number): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: "ep_perf_budget",
    lastSeq,
    scopeHash: null,
    bootstrapComplete: true,
    bootstrapPhase: "ready",
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt: null,
    lastPullAt: null,
    lastPushAt: null,
    serverInstanceId: "srv_perf_budget",
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    workspaceSchemaVersion: 1,
  };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function mountActiveQuery(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  initialData: unknown,
  onHttpFetch: () => void,
): () => void {
  queryClient.setQueryData(queryKey, initialData);
  const observer = new QueryObserver(queryClient, {
    queryKey,
    queryFn: () => {
      onHttpFetch();
      return new Promise(() => undefined);
    },
    staleTime: Infinity,
  });
  return observer.subscribe(() => undefined);
}

function createMockTransport(overrides: Partial<SyncTransport> = {}): SyncTransport {
  return {
    whoami: () =>
      Promise.resolve({
        workspaceId: asWorkspaceId("ws_perf_budget"),
        actorKey: "human:usr_1",
        serverInstanceId: "srv_perf_budget",
      }),
    pull: (): Promise<SyncPullResponse> =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
        serverInstanceId: "srv_perf_budget",
        syncEpoch: "ep_perf_budget",
        serverCurrentSeq: 1,
        scopeHash: "scope_1",
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 1,
        workspaceSchemaVersion: 1,
        bootstrapStartSeq: null,
        rebootstrapRequired: false,
        rebootstrapReason: null,
      }),
    push: (): Promise<SyncPushResponse> =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
        syncEpoch: "ep_perf_budget",
        serverCurrentSeq: 1,
        results: [],
        workspaceSchemaVersion: 1,
      }),
    checksums: () =>
      Promise.resolve({
        syncEpoch: "ep_perf_budget",
        serverCurrentSeq: 1,
        stale: false,
        buckets: [],
      }),
    uploadBlobChunk: (sha256, index, totalChunks, bytes) =>
      Promise.resolve({
        sha256,
        chunkIndex: index,
        totalChunks,
        receivedChunks: totalChunks,
        complete: true,
        byteSize: bytes.byteLength,
      }),
    getOversizeEntity: () => Promise.reject(new Error("unused")),
    uploadAttachment: () => Promise.reject(new Error("unused")),
    ...overrides,
  };
}

describe("Task 5.3 Client Quantitative Performance Budgets", () => {
  const WS_ID = asWorkspaceId("ws_perf_budget");
  const SPC_A = asSpaceId("spc_perf_a");
  const SPC_B = asSpaceId("spc_perf_b");

  test("Budget 1: 1,000 docs + 500 tasks incremental 2-doc delta hydrates active queries with bounded SQLite RPCs and stales inactive /tasks with 0 RPC/HTTP", async () => {
    const db = new Database(":memory:");
    activeDbs.push(db);
    const exec = createCountingBunSqliteExecutor(db);
    await initializeSqliteSyncSchema(exec);
    const store = new SqliteReplicaStore(exec, "ns_budget_delta_1000");

    const seedEntries: StoredSyncEntity[] = [];
    for (let i = 1; i <= 1000; i += 1) {
      const docId = asDocumentId(`doc_b1_${String(i).padStart(4, "0")}`);
      const updatedAt = `2026-12-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`;
      const doc = makeTestDocument({
        id: docId,
        workspaceId: WS_ID,
        spaceId: SPC_A,
        title: `Doc ${i} v1`,
        slug: `doc-${i}`,
        version: 1,
        updatedAt,
      });
      seedEntries.push({
        ...buildReplicaEntityRecord("document", docId, doc, {
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: docId,
          version: 1,
          updatedAt,
        }),
        syncSeq: i,
      });
    }
    for (let i = 1; i <= 500; i += 1) {
      const taskId = asTaskId(`tsk_b1_${String(i).padStart(4, "0")}`);
      const task = makeTestTask({
        id: taskId,
        workspaceId: WS_ID,
        spaceId: SPC_A,
        title: `Task ${i} v1`,
        sequenceNumber: i,
        taskKey: `PRF-${i}`,
        version: 1,
      });
      seedEntries.push({
        ...buildReplicaEntityRecord("task", taskId, task, {
          spaceId: SPC_A,
          scopeRootType: "task",
          scopeRootId: taskId,
          version: 1,
          updatedAt: FIXED_TEST_ISO,
        }),
        syncSeq: 1000 + i,
      });
    }
    await store.applyEntriesMonotonic(seedEntries, [], readyMeta(1500));

    const doc1Id = asDocumentId("doc_b1_1000");
    const doc2Id = asDocumentId("doc_b1_0999");
    const task1Id = asTaskId("tsk_b1_0001");

    const queryClient = makeQueryClient();
    const activeDocKey = inkadeQueryKeys.document(doc1Id);
    const activeListKey = inkadeQueryKeys.documents({ spaceId: SPC_A, limit: 50 });
    const unsubDoc = mountActiveQuery(
      queryClient,
      activeDocKey,
      makeTestDocument({ id: doc1Id, spaceId: SPC_A, title: "Doc 1000 v1", version: 1 }),
      () => undefined,
    );
    const unsubList = mountActiveQuery(
      queryClient,
      activeListKey,
      [
        makeTestDocument({ id: doc1Id, spaceId: SPC_A, title: "Doc 1000 v1", version: 1 }),
        makeTestDocument({ id: doc2Id, spaceId: SPC_A, title: "Doc 999 v1", version: 1 }),
      ],
      () => undefined,
    );
    cleanups.push(() => {
      unsubDoc();
      unsubList();
    });

    let inactiveHttpCount = 0;
    const inactiveTasksKey = inkadeQueryKeys.tasks({});
    const inactiveTaskKey = inkadeQueryKeys.task(task1Id);
    for (const [key, data] of [
      [inactiveTasksKey, []],
      [inactiveTaskKey, makeTestTask({ id: task1Id, title: "Task 1 v1", version: 1 })],
    ] as const) {
      queryClient.getQueryCache().build(queryClient, {
        queryKey: key,
        queryFn: () => {
          inactiveHttpCount += 1;
          return data;
        },
      });
      queryClient.setQueryData(key, data);
    }

    // Apply 2 docs + 1 task delta to SQLite replica.
    const deltaIso = "2026-12-02T12:00:00.000Z";
    const doc1V2 = makeTestDocument({
      id: doc1Id,
      workspaceId: WS_ID,
      spaceId: SPC_A,
      title: "Doc 1000 v2",
      slug: "doc-1000",
      version: 2,
      updatedAt: deltaIso,
    });
    const doc2V2 = makeTestDocument({
      id: doc2Id,
      workspaceId: WS_ID,
      spaceId: SPC_A,
      title: "Doc 999 v2",
      slug: "doc-999",
      version: 2,
      updatedAt: deltaIso,
    });
    const task1V2 = makeTestTask({
      id: task1Id,
      workspaceId: WS_ID,
      spaceId: SPC_A,
      title: "Task 1 v2",
      sequenceNumber: 1,
      taskKey: "PRF-1",
      version: 2,
      updatedAt: deltaIso,
    });
    await store.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord("document", doc1Id, doc1V2, {
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: doc1Id,
          version: 2,
          updatedAt: deltaIso,
        }),
        syncSeq: 1501,
      },
      {
        ...buildReplicaEntityRecord("document", doc2Id, doc2V2, {
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: doc2Id,
          version: 2,
          updatedAt: deltaIso,
        }),
        syncSeq: 1502,
      },
      {
        ...buildReplicaEntityRecord("task", task1Id, task1V2, {
          spaceId: SPC_A,
          scopeRootType: "task",
          scopeRootId: task1Id,
          version: 2,
          updatedAt: deltaIso,
        }),
        syncSeq: 1503,
      },
    ]);

    let getEntityDocCalls = 0;
    let getEntityTaskCalls = 0;
    let listEntitiesCalls = 0;
    const origGetEntity = store.getEntity.bind(store);
    const origListEntities = store.listEntities.bind(store);
    store.getEntity = async (entityType, entityId) => {
      if (entityType === "document") getEntityDocCalls += 1;
      if (entityType === "task") getEntityTaskCalls += 1;
      return origGetEntity(entityType, entityId);
    };
    store.listEntities = async (entityType, filter) => {
      listEntitiesCalls += 1;
      return origListEntities(entityType, filter);
    };

    exec.resetCalls();
    const t0 = performance.now();
    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      delta: {
        upserts: [
          { entityType: "document", entityId: doc1Id },
          { entityType: "document", entityId: doc2Id },
          { entityType: "task", entityId: task1Id },
        ],
        deletes: [],
        reset: false,
      },
    });
    const elapsedMs = performance.now() - t0;

    const sqliteReadRpcs = exec.getReadRpcCount();
    const totalSqliteCalls = exec.getCalls().length;

    expect(queryClient.getQueryData<DocumentRecord>(activeDocKey)?.title).toBe("Doc 1000 v2");
    const listData = queryClient.getQueryData<readonly DocumentSummary[]>(activeListKey);
    expect(listData?.find((d) => d.id === doc1Id)?.title).toBe("Doc 1000 v2");
    expect(listData?.find((d) => d.id === doc2Id)?.title).toBe("Doc 999 v2");

    // Bounded SQLite RPC invariants (proportional to active observers, never O(1000)).
    expect(sqliteReadRpcs).toBeLessThanOrEqual(15);
    expect(totalSqliteCalls).toBeLessThanOrEqual(15);
    expect(listEntitiesCalls).toBe(0);
    expect(getEntityDocCalls).toBeLessThanOrEqual(2);
    expect(getEntityTaskCalls).toBe(0);

    // Inactive /tasks marked stale synchronously with 0 SQLite task reads and 0 HTTP.
    expect(queryClient.getQueryState(inactiveTasksKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryCache().find({ queryKey: inactiveTasksKey })?.isStale()).toBe(true);
    expect(queryClient.getQueryState(inactiveTaskKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryCache().find({ queryKey: inactiveTaskKey })?.isStale()).toBe(true);
    expect(inactiveHttpCount).toBe(0);
    expect(elapsedMs).toBeLessThan(200);

    console.info(
      `[PERF-BUDGET-1] delta_hydration docs=1000 tasks=500 activeObservers=2 sqliteReadRpcs=${sqliteReadRpcs} totalSqliteCalls=${totalSqliteCalls} getEntityDocs=${getEntityDocCalls} getEntityTasks=${getEntityTaskCalls} listEntities=${listEntitiesCalls} inactiveHttp=${inactiveHttpCount} elapsedMs=${elapsedMs.toFixed(2)}`,
    );
  });

  test("Budget 2: 100-doc batch applyEntriesMonotonic completes in <= 4 executor/Worker RPC round-trips", async () => {
    const db = new Database(":memory:");
    activeDbs.push(db);
    const exec = createCountingBunSqliteExecutor(db);
    await initializeSqliteSyncSchema(exec);
    const store = new SqliteReplicaStore(exec, "ns_budget_batch_100");

    // Pre-seed property schema so properties, tags, and FTS5 indexing are all exercised.
    await store.applyEntriesMonotonic([
      {
        key: "entity_property_schema:eps_budget_doc",
        entityType: "entity_property_schema",
        entityId: "eps_budget_doc",
        spaceId: SPC_A,
        scopeRootType: "space",
        scopeRootId: SPC_A,
        syncSeq: 1,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
        data: {
          id: "eps_budget_doc",
          entityType: "document",
          scopeType: "space",
          scopeId: SPC_A,
          schemaVersion: 1,
          fields: [{ key: "priority_rank", label: "Rank", type: "number", options: [] }],
        },
      },
    ]);

    const batch100: StoredSyncEntity[] = [];
    for (let i = 0; i < 100; i += 1) {
      const docId = asDocumentId(`doc_b2_${String(i).padStart(3, "0")}`);
      const doc = makeTestDocument({
        id: docId,
        workspaceId: WS_ID,
        spaceId: SPC_A,
        kind: i % 2 === 0 ? "article" : "outline",
        title: `Batch Document ${i}`,
        slug: `batch-document-${i}`,
        excerpt: `Excerpt for batch item ${i}`,
        contentText: `Indexed content token batch100_${i}`,
        tags: ["perf/batch", `bucket_${i % 5}`],
        properties: { priority_rank: i + 1 },
        version: 1,
      });
      batch100.push({
        ...buildReplicaEntityRecord("document", docId, doc, {
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: docId,
          version: 1,
          updatedAt: FIXED_TEST_ISO,
        }),
        syncSeq: i + 10,
      });
    }

    exec.resetCalls();
    const t0 = performance.now();
    const result = await store.applyEntriesMonotonic(batch100, undefined, {
      lastSeq: 120,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
    });
    const elapsedMs = performance.now() - t0;
    const rpcCalls = exec.getCalls();

    expect(result.appliedCount).toBe(100);
    expect(result.appliedEntities).toHaveLength(100);
    expect(result.deletedEntities).toEqual([]);
    expect(rpcCalls.length).toBeLessThanOrEqual(4);
    expect(rpcCalls.map((c) => c.kind)).toEqual(["tx_begin", "tx_batch", "tx_batch", "tx_commit"]);

    const countRow = await exec.get<{ readonly cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM local_replica_entities WHERE entity_type = 'document'",
    );
    expect(countRow?.cnt).toBe(100);

    console.info(
      `[PERF-BUDGET-2] batch_apply_100_docs rpcCount=${rpcCalls.length} sequence=${rpcCalls.map((c) => c.kind).join(",")} writeStmts=${rpcCalls[2]?.statementCount ?? 0} elapsedMs=${elapsedMs.toFixed(2)}`,
    );
  });

  test("Budget 3: 1,000-doc local single-SQL searchEnriched executes with 0 getEntity and p95 < 25ms", async () => {
    const db = new Database(":memory:");
    activeDbs.push(db);
    const exec = createCountingBunSqliteExecutor(db);
    await initializeSqliteSyncSchema(exec);
    const store = new SqliteReplicaStore(exec, "ns_budget_search_1000");
    const searchIndex = new SqliteFtsSearchIndex(exec);

    const cjkKnowledge = "\u77e5\u8bc6\u5e93\u67b6\u6784";
    const cjkSyncEngine = "\u540c\u6b65\u5f15\u64ce";
    const cjkOfflineSearch = "\u79bb\u7ebf\u68c0\u7d22";

    const entries: StoredSyncEntity[] = [];
    for (let i = 0; i < 1000; i += 1) {
      const docId = asDocumentId(`doc_b3_${String(i).padStart(4, "0")}`);
      const spaceId = i % 2 === 0 ? SPC_A : SPC_B;
      const kind = i % 3 === 0 ? "outline" : i % 3 === 1 ? "article" : "clip";
      const tag = i % 5 === 0 ? "perf/sqlite" : "notes/general";
      const cjkPhrase =
        i % 4 === 0 ? cjkKnowledge : i % 4 === 1 ? cjkSyncEngine : cjkOfflineSearch;
      const doc = makeTestDocument({
        id: docId,
        workspaceId: WS_ID,
        spaceId,
        kind,
        title: `Searchable ${cjkPhrase} Note ${i}`,
        slug: `searchable-note-${i}`,
        excerpt: `Canonical excerpt ${i} (${cjkPhrase})`,
        contentText: `SQLite FTS5 single query benchmark token_${i % 25} ${cjkPhrase} camelCaseQueryToken`,
        tags: [tag, `cohort_${i % 10}`],
        version: 1,
      });
      entries.push({
        ...buildReplicaEntityRecord("document", docId, doc, {
          spaceId,
          scopeRootType: "document",
          scopeRootId: docId,
          version: 1,
          updatedAt: FIXED_TEST_ISO,
        }),
        syncSeq: i + 1,
      });
    }
    await store.applyEntriesMonotonic(entries, [], readyMeta(1000));

    let getEntityCalls = 0;
    const origGetEntity = store.getEntity.bind(store);
    store.getEntity = async (entityType, entityId) => {
      getEntityCalls += 1;
      return origGetEntity(entityType, entityId);
    };

    const queryPlan: ReadonlyArray<{
      readonly query: string;
      readonly options?: Parameters<SqliteFtsSearchIndex["searchEnriched"]>[1];
    }> = [
      { query: "camelCaseQueryToken", options: { limit: 20 } },
      { query: "token_7", options: { spaceIds: [SPC_A], limit: 20 } },
      { query: cjkKnowledge, options: { limit: 20 } },
      { query: cjkSyncEngine, options: { spaceIds: [SPC_B], limit: 20 } },
      { query: cjkOfflineSearch, options: { kind: "article", limit: 20 } },
      { query: "benchmark", options: { tag: "#perf/sqlite", limit: 20 } },
    ];

    // Warm up query plan cache once before timing.
    for (const item of queryPlan) {
      const warmupHits = await searchIndex.searchEnriched(item.query, item.options);
      expect(warmupHits.length).toBeGreaterThan(0);
    }

    getEntityCalls = 0;
    const samplesMs: number[] = [];
    for (let round = 0; round < 5; round += 1) {
      for (const item of queryPlan) {
        const t0 = performance.now();
        const hits = await searchIndex.searchEnriched(item.query, item.options);
        samplesMs.push(performance.now() - t0);
        expect(hits.length).toBeGreaterThan(0);
        expect(hits[0]?.title.length ?? 0).toBeGreaterThan(0);
        expect(hits[0]?.excerpt.length ?? 0).toBeGreaterThan(0);
      }
    }

    const sorted = [...samplesMs].sort((a, b) => a - b);
    const p50Ms = percentile(sorted, 50);
    const p95Ms = percentile(sorted, 95);
    const maxMs = sorted[sorted.length - 1] ?? 0;

    expect(getEntityCalls).toBe(0);
    // Isolated serial runner enforces strict < 25ms p95 budget (no parallel shard CPU contention).
    expect(p95Ms).toBeLessThan(25);

    console.info(
      `[PERF-BUDGET-3] searchEnriched_1000_docs queries=${samplesMs.length} p50Ms=${p50Ms.toFixed(2)} p95Ms=${p95Ms.toFixed(2)} maxMs=${maxMs.toFixed(2)} getEntityCalls=${getEntityCalls}`,
    );
  });

  test("Budget 6: bootstrapped steady-state document open issues 0 core HTTP reads and 0 unopened secondary HTTP requests", async () => {
    const db = new Database(":memory:");
    activeDbs.push(db);
    const exec = createCountingBunSqliteExecutor(db);
    await initializeSqliteSyncSchema(exec);

    const ns = "ns_budget_doc_open_6";
    const replicaStore = new SqliteReplicaStore(exec, ns);
    const outboxStore = new MemoryOutboxStore(ns);

    const spaceId = asSpaceId("spc_b6_open");
    const docId = asDocumentId("doc_b6_outline");
    const node1Id = asOutlineNodeId("nod_b6_1");
    const node2Id = asOutlineNodeId("nod_b6_2");
    const comment1Id = asEntityCommentId("cmt_b6_1");

    const space: Space = {
      id: spaceId,
      workspaceId: WS_ID,
      parentId: null,
      name: "Budget Space",
      slug: "budget-space",
      icon: "book",
      color: "indigo",
      defaultKind: "outline",
      sortOrder: 0,
      archivedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      guidanceDocId: null,
    };
    const doc = makeTestDocument({
      id: docId,
      workspaceId: WS_ID,
      spaceId,
      kind: "outline",
      title: "Steady State Outline Doc",
      slug: "steady-state-outline-doc",
      version: 3,
    });
    const makeNode = (id: string, orderKey: string, text: string): OutlineNode => ({
      id: asOutlineNodeId(id),
      documentId: docId,
      parentNodeId: null,
      orderKey,
      contentMarkdown: text,
      contentText: text,
      checked: null,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      deletedAt: null,
      noteMarkdown: "",
      noteText: "",
      mirrorOfNodeId: null,
      mirrorCount: null,
      rolledOverToDocId: null,
      embeddedEntity: null,
    });
    const node1 = makeNode(node1Id, "a0", "First outline bullet");
    const node2 = makeNode(node2Id, "a1", "Second outline bullet");
    const comment1: EntityCommentRecord = {
      id: comment1Id,
      workspaceId: WS_ID,
      spaceId,
      targetType: "document",
      targetId: docId,
      parentId: null,
      anchorKind: "entity",
      anchor: null,
      bodyMarkdown: "Local comment",
      color: "sky",
      status: "open",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      trustTier: "owner_authored",
      version: 1,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      deletedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };

    await replicaStore.applyEntriesMonotonic(
      [
        {
          ...buildReplicaEntityRecord("space", spaceId, space, {
            spaceId,
            scopeRootType: "space",
            scopeRootId: spaceId,
            updatedAt: FIXED_TEST_ISO,
          }),
          syncSeq: 1,
        },
        {
          ...buildReplicaEntityRecord("document", docId, doc, {
            spaceId,
            scopeRootType: "document",
            scopeRootId: docId,
            version: 3,
            updatedAt: FIXED_TEST_ISO,
          }),
          syncSeq: 2,
        },
        {
          ...buildReplicaEntityRecord("outline_node", node1Id, node1, {
            spaceId,
            scopeRootType: "document",
            scopeRootId: docId,
            updatedAt: FIXED_TEST_ISO,
          }),
          syncSeq: 3,
        },
        {
          ...buildReplicaEntityRecord("outline_node", node2Id, node2, {
            spaceId,
            scopeRootType: "document",
            scopeRootId: docId,
            updatedAt: FIXED_TEST_ISO,
          }),
          syncSeq: 4,
        },
        {
          ...buildReplicaEntityRecord("entity_comment", comment1Id, comment1, {
            spaceId,
            scopeRootType: "document",
            scopeRootId: docId,
            updatedAt: FIXED_TEST_ISO,
          }),
          syncSeq: 5,
        },
      ],
      [],
      readyMeta(5),
    );

    const engine = new SyncEngine({
      namespace: ns,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createMockTransport(),
    });
    await engine.start();
    cleanups.push(() => engine.stop());

    const httpRequests: string[] = [];
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4395",
      fetch: (input: string | URL | Request) => {
        const rawUrl =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const pathname = new URL(rawUrl).pathname;
        httpRequests.push(pathname);
        if (pathname.endsWith("/backlinks")) {
          return Promise.resolve(jsonResponse({ backlinks: [] }));
        }
        if (pathname.endsWith("/related")) {
          return Promise.resolve(jsonResponse({ related: [] }));
        }
        if (pathname.endsWith("/revisions")) {
          return Promise.resolve(jsonResponse({ revisions: [] }));
        }
        return Promise.resolve(jsonResponse({ unexpected: pathname }, 500));
      },
    });

    const queryClient = makeQueryClient();
    const observed: {
      syncCtx?: SyncEngineContextValue | null | undefined;
      title?: string | undefined;
      nodeCount?: number | undefined;
      commentCount?: number | undefined;
      spaceCount?: number | undefined;
    } = {};

    function SyncRegistrar(): null {
      observed.syncCtx = useOptionalSyncEngine();
      return null;
    }

    function DocumentOpenProbe({
      relationsExpanded,
      revisionsExpanded,
    }: {
      readonly relationsExpanded: boolean;
      readonly revisionsExpanded: boolean;
    }): null {
      const docQ = useInkadeDocument(docId);
      const outlineQ = useInkadeOutlineNodes(docId);
      const commentsQ = useInkadeEntityComments({ targetType: "document", targetId: docId });
      const spacesQ = useInkadeSpaces();
      // Secondary surface queries remain gated until expanded.
      useInkadeBacklinks(docId, { enabled: relationsExpanded });
      useInkadeRelatedDocuments(docId, 8, { enabled: relationsExpanded });
      useInkadeRevisions(docId, { enabled: revisionsExpanded });

      useEffect(() => {
        observed.title = docQ.data?.title;
        observed.nodeCount = outlineQ.data?.length;
        observed.commentCount = commentsQ.data?.length;
        observed.spaceCount = spacesQ.data?.length;
      }, [docQ.data, outlineQ.data, commentsQ.data, spacesQ.data]);
      return null;
    }

    let setOpenDoc!: (open: boolean) => void;
    let setRelationsExpanded!: (expanded: boolean) => void;
    function Harness(): React.ReactNode {
      const [openDoc, setOpen] = useState(false);
      const [relationsExpanded, setRel] = useState(false);
      setOpenDoc = setOpen;
      setRelationsExpanded = setRel;
      return (
        <QueryClientProvider client={queryClient}>
          <InkadeSdkProvider client={client} queryClient={queryClient}>
            <SyncEngineProvider
              engine={engine}
              replicaStore={replicaStore}
              outboxStore={outboxStore}
              queryClient={queryClient}
            >
              <SyncRegistrar />
              {openDoc ? (
                <DocumentOpenProbe relationsExpanded={relationsExpanded} revisionsExpanded={false} />
              ) : null}
            </SyncEngineProvider>
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    }

    const mount = mountInDom(<Harness />);
    cleanups.push(() => mount.unmount());

    const syncCtx = await waitForCondition(() => observed.syncCtx, {
      label: "sync context mounted for doc open budget",
    });
    act(() => {
      syncCtx.realtimeFreshness?.setRealtimeConnected(true);
    });
    expect(isRealtimeReplicaFresh(syncCtx)).toBe(true);

    httpRequests.length = 0;
    const openT0 = performance.now();
    act(() => {
      setOpenDoc(true);
    });

    await waitForCondition(
      () =>
        observed.title === "Steady State Outline Doc" &&
        observed.nodeCount === 2 &&
        observed.commentCount === 1 &&
        observed.spaceCount === 1,
      { label: "steady-state document, outline nodes, comments, and spaces served from SQLite" },
    );
    const openElapsedMs = performance.now() - openT0;

    // Wait one micro-turn to confirm no lazy/background HTTP fetches were scheduled.
    await new Promise((r) => setTimeout(r, 20));
    expect(httpRequests).toEqual([]);

    // Expanding relations drawer fetches only the expanded secondary endpoints, still 0 core reads.
    act(() => {
      setRelationsExpanded(true);
    });
    await waitForCondition(
      () =>
        httpRequests.some((p) => p.endsWith("/backlinks")) &&
        httpRequests.some((p) => p.endsWith("/related")),
      { label: "expanded secondary relations queries fired on demand" },
    );
    expect(httpRequests).toHaveLength(2);

    console.info(
      `[PERF-BUDGET-6] steady_doc_open coreHttp=0 unopenedSecondaryHttp=0 onExpandSecondaryHttp=${httpRequests.length} openElapsedMs=${openElapsedMs.toFixed(2)}`,
    );
  });
});
