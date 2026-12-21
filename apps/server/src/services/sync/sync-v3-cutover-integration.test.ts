import { Database, type SQLQueryBindings } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityTagId,
  asObjectId,
  compileObjectQueryToSql,
  createClientDeterministicId,
  encodeObjectQueryCursor,
  ENTITY_TYPE_MANIFEST_HASH,
  ID_PREFIXES,
  sha256Hex,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type CustomEntityType,
  type ObjectId,
  type ObjectQueryAST,
  type ObjectQueryScopeFilter,
  type ObjectQuerySortField,
  type QueryCursorValue,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushRequest,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient, type FetchLike, type InkadeClient } from "@inkade/sdk";
import {
  createSdkSyncTransport,
  SyncEngine,
  SyncEngineOperationError,
  type SyncEngineOptions,
} from "@inkade/sync-engine";
import {
  initializeSqliteSyncSchema,
  SqliteFtsSearchIndex,
  SqliteOutboxStore,
  SqliteReplicaStore,
  type SqliteExecutor,
} from "@inkade/sync-engine/sqlite-adapter";
import type { InkadeAppInstance } from "../../app.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  TINY_PNG_BYTES,
} from "../../test/harness.ts";
import { buildClientAliasKey } from "./sync-push-aliases.ts";

registerAutoCleanup();

interface ClientSyncDbBundle {
  readonly db: Database;
  readonly exec: SqliteExecutor;
  readonly replicaStore: SqliteReplicaStore;
  readonly outboxStore: SqliteOutboxStore;
  readonly searchIndex: SqliteFtsSearchIndex;
  close(): void;
}

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly bodyText: string | null;
}

interface QueryParityCase {
  readonly name: string;
  readonly ast: ObjectQueryAST;
}

const activeClientBundles: ClientSyncDbBundle[] = [];
const activeEngines: SyncEngine[] = [];

afterEach(async () => {
  while (activeEngines.length > 0) {
    const engine = activeEngines.pop();
    if (engine) await engine.stop();
  }
  while (activeClientBundles.length > 0) {
    activeClientBundles.pop()?.close();
  }
});

function toSqliteBindings(params?: readonly unknown[]): SQLQueryBindings[] {
  if (!params || params.length === 0) return [];
  const out: SQLQueryBindings[] = [];
  for (const item of params) {
    if (
      item === null ||
      typeof item === "string" ||
      typeof item === "number" ||
      typeof item === "boolean" ||
      typeof item === "bigint" ||
      item instanceof Uint8Array
    ) {
      out.push(item);
    } else {
      out.push(JSON.stringify(item));
    }
  }
  return out;
}

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  return {
    exec(sql) {
      db.exec(sql);
    },
    run(sql, params) {
      const res = db.query(sql).run(...toSqliteBindings(params));
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const row = db.query(sql).get(...toSqliteBindings(params));
      return (row ?? null) as T | null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      return db.query(sql).all(...toSqliteBindings(params)) as T[];
    },
  };
}

async function createClientSyncDb(namespace: string): Promise<ClientSyncDbBundle> {
  const db = new Database(":memory:");
  const exec = createBunSqliteExecutor(db);
  await initializeSqliteSyncSchema(exec);
  const replicaStore = new SqliteReplicaStore(exec, namespace);
  const outboxStore = new SqliteOutboxStore(exec, namespace);
  const searchIndex = new SqliteFtsSearchIndex(exec);
  const bundle: ClientSyncDbBundle = {
    db,
    exec,
    replicaStore,
    outboxStore,
    searchIndex,
    close() {
      db.close();
    },
  };
  activeClientBundles.push(bundle);
  return bundle;
}

function createTrackedSdk(
  instance: InkadeAppInstance,
  options: { readonly token?: string | undefined } = {},
): {
  readonly sdk: InkadeClient;
  readonly requests: RecordedRequest[];
  clearRequests: () => void;
} {
  const requests: RecordedRequest[] = [];
  const customFetch: FetchLike = async (input, init) => {
    const req =
      input instanceof Request
        ? init
          ? new Request(input, init)
          : input
        : new Request(input instanceof URL ? input.toString() : input, init);
    let bodyText: string | null = null;
    const contentType = req.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      bodyText = await req.clone().text();
    }
    const res = await instance.fetch(req);
    requests.push({ method: req.method, url: req.url, status: res.status, bodyText });
    return res;
  };
  const sdk = createInkadeClient({
    baseUrl: "http://inkade.test",
    fetch: customFetch,
    ...(options.token !== undefined ? { token: options.token } : {}),
  });
  return {
    sdk,
    requests,
    clearRequests: () => {
      requests.length = 0;
    },
  };
}

function createManagedEngine(
  clientId: string,
  namespace: string,
  localDb: ClientSyncDbBundle,
  sdk: InkadeClient,
  extra: Partial<
    Pick<
      SyncEngineOptions,
      | "now"
      | "checksumCooldownMs"
      | "initialOnline"
      | "namespaceProtocolVersion"
      | "uncommittedDrafts"
      | "persistedNamespaces"
    >
  > = {},
): SyncEngine {
  const engine = new SyncEngine({
    clientId,
    namespace,
    replicaStore: localDb.replicaStore,
    outboxStore: localDb.outboxStore,
    searchIndex: localDb.searchIndex,
    transport: createSdkSyncTransport(sdk),
    localDebounceMs: 0,
    fallbackPullIntervalMs: 0,
    ...extra,
  });
  activeEngines.push(engine);
  return engine;
}

function readServerSortFieldValue(
  row: Readonly<Record<string, unknown>>,
  field: ObjectQuerySortField,
): QueryCursorValue {
  const raw = row[field];
  if (raw === undefined || raw === null) return null;
  if (field === "pinned") {
    return typeof raw === "boolean" ? (raw ? 1 : 0) : Number(raw);
  }
  if (typeof raw === "string" || typeof raw === "number") return raw;
  return typeof raw === "boolean" ? (raw ? 1 : 0) : null;
}

function executeServerObjectQuery(
  sqlite: Database,
  ast: ObjectQueryAST,
  scopeFilter: ObjectQueryScopeFilter,
): {
  readonly itemIds: readonly string[];
  readonly totalCount: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
} {
  const compiled = compileObjectQueryToSql(ast, scopeFilter, "server", { overfetchOne: true });
  if (compiled.isEmpty) {
    return { itemIds: [], totalCount: 0, hasMore: false, nextCursor: null };
  }
  const countRow = sqlite
    .query<{ readonly total: number }, SQLQueryBindings[]>(compiled.countSql)
    .get(...toSqliteBindings(compiled.countParams));
  const rows = sqlite
    .query<Record<string, unknown>, SQLQueryBindings[]>(compiled.sql)
    .all(...toSqliteBindings(compiled.params));
  const hasMore = rows.length > compiled.limit;
  if (hasMore) rows.pop();

  const lastRow = rows[rows.length - 1];
  const lastId = lastRow && typeof lastRow.id === "string" ? lastRow.id : null;
  const nextCursor =
    hasMore && lastRow && lastId !== null
      ? encodeObjectQueryCursor({
          v: 1,
          sort: [...compiled.effectiveSort],
          values: compiled.effectiveSort.map((s) => readServerSortFieldValue(lastRow, s.field)),
          id: lastId,
        })
      : null;

  const itemIds = rows.map((r) => {
    if (typeof r.id !== "string") throw new Error("Server query row missing string id");
    return r.id;
  });
  return {
    itemIds,
    totalCount: Number(countRow?.total ?? 0),
    hasMore,
    nextCursor,
  };
}

async function assertServerReplicaQueryParity(
  sqlite: Database,
  replicaStore: SqliteReplicaStore,
  scopeFilter: ObjectQueryScopeFilter,
  cases: readonly QueryParityCase[],
): Promise<void> {
  for (const testCase of cases) {
    let cursor: string | undefined;
    let guard = 0;
    while (guard < 20) {
      guard += 1;
      const astPage: ObjectQueryAST = cursor !== undefined ? { ...testCase.ast, cursor } : testCase.ast;
      const serverPage = executeServerObjectQuery(sqlite, astPage, scopeFilter);
      const replicaPage = await replicaStore.queryEntitiesByAst(astPage, scopeFilter);
      const replicaIds = replicaPage.items.map((item) => item.entityId);
      expect(replicaIds, `${testCase.name} page=${guard} itemIds`).toEqual([
        ...serverPage.itemIds,
      ]);
      expect(replicaPage.totalCount, `${testCase.name} page=${guard} totalCount`).toBe(
        serverPage.totalCount,
      );
      expect(replicaPage.hasMore, `${testCase.name} page=${guard} hasMore`).toBe(serverPage.hasMore);
      if (!serverPage.hasMore || serverPage.nextCursor === null) break;
      cursor = serverPage.nextCursor;
    }
    expect(guard).toBeLessThan(20);
  }
}

async function insertLegacyV2MutationRow(
  localDb: ClientSyncDbBundle,
  params: {
    readonly mutationId: string;
    readonly clientId: string;
    readonly clientSeq: number;
    readonly partitionKey: string;
    readonly opJson: Readonly<Record<string, unknown>>;
    readonly status: "pending" | "conflict";
  },
): Promise<void> {
  const nowIso = "2026-12-10T00:00:00.000Z";
  await localDb.exec.run(
    `INSERT INTO local_outbox_mutations (
       mutation_id, client_id, client_seq, partition_key, group_id,
       depends_on_json, op_json, status, retry_count, next_retry_at,
       created_at, updated_at
     ) VALUES (?, ?, ?, ?, NULL, '[]', ?, ?, 0, 0, ?, ?)`,
    [
      params.mutationId,
      params.clientId,
      params.clientSeq,
      params.partitionKey,
      JSON.stringify(params.opJson),
      params.status,
      nowIso,
      nowIso,
    ],
  );
}

let testEnvelopeSeq = 1;

function makeRawSyncPushEnvelope(
  clientId: string,
  partitionKey: string,
  op: SyncMutationOp,
): SyncMutationEnvelope {
  return {
    mutationId: `mut_int_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
    clientId,
    clientSeq: testEnvelopeSeq++,
    partitionKey,
    createdAt: new Date().toISOString(),
    op,
  };
}

function makeRawPushRequest(
  clientId: string,
  mutations: readonly SyncMutationEnvelope[],
): SyncPushRequest {
  return {
    clientId,
    protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    mutations,
  };
}

function parseJsonRequests(
  requests: readonly RecordedRequest[],
  pathFragment: string,
): unknown[] {
  const parsed: unknown[] = [];
  for (const r of requests) {
    if (r.url.includes(pathFragment) && r.bodyText !== null) {
      parsed.push(JSON.parse(r.bodyText));
    }
  }
  return parsed;
}

describe("Wave 3C Sync V3 E2E Cutover & 100-Cycle Dynamic Type Integration", () => {
  test("Task 4.1: clean V2 replica resets disposable cache only and completes V3 sync; dirty active+inactive V2 fails closed (0 DLQ, 0 network) until explicit discard", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-v3-int-41-",
      inMemory: true,
      seedMode: "structure_only",
    });
    const owner = makeOwnerPrincipal();
    const seededDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Cutover Server Seed",
      contentMarkdown: "Authoritative V3 seed",
    });
    const { sdk: ownerSdk, requests, clearRequests } = createTrackedSdk(instance);

    // 1A: Drained V2 namespace resets ONLY disposable Replica Zone and keeps outbox aliases/uploaded blobs.
    const cleanDb = await createClientSyncDb("ns_v2_drained_int");
    const staleDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    await cleanDb.replicaStore.applyEntriesMonotonic(
      [
        {
          key: `document:${staleDocId}`,
          entityType: "document",
          entityId: staleDocId,
          spaceId: DEFAULT_SPACE_IDS.inbox,
          scopeRootType: "document",
          scopeRootId: staleDocId,
          syncSeq: 7,
          version: 1,
          updatedAt: "2026-12-10T00:00:00.000Z",
          data: { id: staleDocId, title: "Old V2 Cache" },
        },
      ],
      [],
      {
        key: "primary",
        syncEpoch: "ep_old_v2",
        lastSeq: 7,
        scopeHash: "old_scope",
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: 0,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: "srv_old",
        protocolVersion: 2,
        workspaceSchemaVersion: 1,
      },
    );
    const keepAliasOldId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const uploadedBlobId = asAttachmentId(createClientDeterministicId(ID_PREFIXES.attachment));
    await cleanDb.outboxStore.putAlias("document", keepAliasOldId, seededDoc.id);
    await cleanDb.outboxStore.putPendingBlob({
      attachmentId: uploadedBlobId,
      documentId: seededDoc.id,
      filename: "uploaded.png",
      mimeType: "image/png",
      byteSize: TINY_PNG_BYTES.byteLength,
      sha256: sha256Hex(TINY_PNG_BYTES),
      bytes: TINY_PNG_BYTES,
      status: "uploaded",
      createdAt: "2026-12-10T00:00:00.000Z",
      orphanedAt: null,
    });

    const cleanEngine = createManagedEngine("cli_clean_cutover", "ns_v2_drained_int", cleanDb, ownerSdk, {
      namespaceProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    });
    await cleanEngine.start();
    expect(cleanEngine.getState().protocolMismatchBlocked).toBe(false);
    expect(await cleanDb.replicaStore.getEntity("document", staleDocId)).toBeNull();
    expect(cleanEngine.getState().lastSeq).toBe(0);
    expect((await cleanDb.outboxStore.getPendingBlob(uploadedBlobId))?.status).toBe("uploaded");
    expect((await cleanDb.outboxStore.listAliases()).some((a) => a.clientEntityId === keepAliasOldId)).toBe(
      true,
    );

    await cleanEngine.syncNow();
    expect(cleanEngine.getState().bootstrapComplete).toBe(true);
    expect((await cleanDb.replicaStore.getMeta())?.protocolVersion).toBe(LOCAL_SYNC_STORAGE_VERSION);
    expect((await cleanDb.replicaStore.getEntity("document", seededDoc.id))?.entityId).toBe(seededDoc.id);

    const pushDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    await cleanEngine.enqueueMutation({
      op: "object.upsert",
      entityType: "document",
      entityId: pushDocId,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article",
        title: "Clean Cutover Created Doc",
        contentMarkdown: "Created after V3 cutover",
        tags: [],
        pinned: false,
      },
    });
    await cleanEngine.syncNow();
    const serverCreatedDoc = await instance.services.document.getDocument(owner, pushDocId);
    expect(serverCreatedDoc.title).toBe("Clean Cutover Created Doc");

    // 1B: Dirty active + inactive V2 namespaces fail closed (D5): 0 DLQ, 0 network, explicit discard recovers.
    const dirtyActiveDb = await createClientSyncDb("ns_v2_dirty_active");
    const dirtyInactiveDb = await createClientSyncDb("ns_v2_dirty_inactive");
    const v2PendingDoc = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const v2ConflictDoc = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const v2DraftDoc = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const v2StagedBlobId = asAttachmentId(createClientDeterministicId(ID_PREFIXES.attachment));

    await insertLegacyV2MutationRow(dirtyActiveDb, {
      mutationId: "mut_legacy_active_create",
      clientId: "cli_v2_active",
      clientSeq: 1,
      partitionKey: `doc:${v2PendingDoc}`,
      status: "pending",
      opJson: {
        kind: "document.create",
        entityId: v2PendingDoc,
        payload: { spaceId: DEFAULT_SPACE_IDS.inbox, kind: "article", title: "Legacy V2 Create" },
      },
    });
    await insertLegacyV2MutationRow(dirtyInactiveDb, {
      mutationId: "mut_legacy_inactive_conflict",
      clientId: "cli_v2_inactive",
      clientSeq: 2,
      partitionKey: `doc:${v2ConflictDoc}`,
      status: "conflict",
      opJson: {
        kind: "document.update_content",
        entityId: v2ConflictDoc,
        baseVersion: 2,
        contentMarkdown: "unsynced V2 edit",
      },
    });
    await dirtyInactiveDb.outboxStore.putPendingBlob({
      attachmentId: v2StagedBlobId,
      documentId: v2ConflictDoc,
      filename: "legacy-diagram.png",
      mimeType: "image/png",
      byteSize: TINY_PNG_BYTES.byteLength,
      sha256: sha256Hex(TINY_PNG_BYTES),
      bytes: TINY_PNG_BYTES,
      status: "pending_upload",
      createdAt: "2026-12-10T00:00:00.000Z",
      orphanedAt: null,
    });
    await dirtyInactiveDb.replicaStore.applyEntriesMonotonic(
      [
        {
          key: `document:${v2ConflictDoc}`,
          entityType: "document",
          entityId: v2ConflictDoc,
          spaceId: DEFAULT_SPACE_IDS.inbox,
          scopeRootType: "document",
          scopeRootId: v2ConflictDoc,
          syncSeq: 5,
          version: 2,
          updatedAt: "2026-12-10T00:00:00.000Z",
          data: { id: v2ConflictDoc, title: "Inactive Cached" },
        },
      ],
      [],
      {
        key: "primary",
        syncEpoch: "ep_inactive",
        lastSeq: 5,
        scopeHash: "sc_inactive",
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: 0,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: "srv_inactive",
        protocolVersion: 2,
        workspaceSchemaVersion: 1,
      },
    );

    clearRequests();
    const dirtyEngine = createManagedEngine("cli_v3_blocked", "ns_v2_dirty_active", dirtyActiveDb, ownerSdk, {
      namespaceProtocolVersion: 2,
      uncommittedDrafts: [
        {
          documentId: v2DraftDoc,
          baseVersion: 1,
          protocolVersion: 2,
          incompatibleReason: "missing_base_sha256_v2_draft",
        },
      ],
      persistedNamespaces: [
        {
          namespace: "ns_v2_dirty_inactive",
          protocolVersion: 2,
          outboxStore: dirtyInactiveDb.outboxStore,
          replicaStore: dirtyInactiveDb.replicaStore,
        },
      ],
    });
    await dirtyEngine.start();

    const blockedState = dirtyEngine.getState();
    expect(blockedState.protocolMismatchBlocked).toBe(true);
    expect(blockedState.deadLetterCount).toBe(0);
    expect(blockedState.droppedLegacyMutationsCount).toBe(0);
    expect(await dirtyActiveDb.outboxStore.listDeadLetters()).toEqual([]);
    expect(await dirtyInactiveDb.outboxStore.listDeadLetters()).toEqual([]);
    expect((await dirtyActiveDb.outboxStore.listMutations()).map((m) => m.mutationId)).toEqual([
      "mut_legacy_active_create",
    ]);
    expect((await dirtyInactiveDb.outboxStore.listMutations()).map((m) => m.mutationId)).toEqual([
      "mut_legacy_inactive_conflict",
    ]);
    expect((await dirtyInactiveDb.outboxStore.getPendingBlob(v2StagedBlobId))?.bytes).toEqual(
      TINY_PNG_BYTES,
    );

    let blockedSyncErr: unknown = null;
    try {
      await dirtyEngine.syncNow();
    } catch (err) {
      blockedSyncErr = err;
    }
    expect(blockedSyncErr).toBeInstanceOf(SyncEngineOperationError);
    expect((blockedSyncErr as SyncEngineOperationError).code).toBe("PROTOCOL_MISMATCH_BLOCKED");
    expect(requests.filter((r) => r.url.includes("/api/v1/sync/"))).toEqual([]);

    const escapeBundles = await dirtyEngine.exportAllNamespaceEscapeBundles();
    expect(escapeBundles.map((b) => b.namespace)).toEqual(["ns_v2_dirty_active", "ns_v2_dirty_inactive"]);
    expect(escapeBundles[0]?.mutations.map((m) => m.mutationId)).toEqual(["mut_legacy_active_create"]);
    expect(escapeBundles[1]?.mutations.map((m) => m.mutationId)).toEqual([
      "mut_legacy_inactive_conflict",
    ]);
    expect(escapeBundles[1]?.pendingBlobs).toHaveLength(1);

    const postDiscard = await dirtyEngine.confirmDiscardProtocolMismatchAndResetReplica({
      confirmDiscard: true,
      includeInactiveNamespaces: true,
    });
    expect(postDiscard.blocked).toBe(false);
    expect(dirtyEngine.getState().protocolMismatchBlocked).toBe(false);
    expect(await dirtyActiveDb.outboxStore.listMutations()).toEqual([]);
    expect(await dirtyInactiveDb.outboxStore.listMutations()).toEqual([]);
    expect(await dirtyInactiveDb.outboxStore.listPendingBlobSummaries()).toEqual([]);

    await dirtyEngine.syncNow();
    expect(dirtyEngine.getState().bootstrapComplete).toBe(true);
    expect((await dirtyActiveDb.replicaStore.getEntity("document", pushDocId))?.entityId).toBe(pushDocId);
  });

  test("Task 4.2a & 4.2b: Bootstrap/Delta golden query parity + full offline custom:media_asset round trip with object_blob(blobId), tags, comments, and cascade delete", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-v3-int-42ab-",
      inMemory: true,
      seedMode: "structure_only",
    });
    const owner = makeOwnerPrincipal();
    const { sdk: adminSdk } = createTrackedSdk(instance);
    const spaceMedia = await adminSdk.spaces.create({ name: "Media Integration Space" });

    // Configure dynamic custom:media_asset type + property schema.
    await adminSdk.objectTypes.create({
      typeId: "custom:media_asset",
      name: "Media Asset",
      pluralName: "Media Assets",
      allowAgentWrite: true,
      capabilities: ["tags", "comments", "attachments", "search", "customProperties"],
    });
    await adminSdk.propertySchemas.upsert({
      entityType: "custom:media_asset",
      scopeType: "workspace",
      scopeId: null,
      fields: [
        { key: "rating", label: "Rating", type: "number" },
        {
          key: "channels",
          label: "Channels",
          type: "multi_select",
          options: [
            { value: "hero", label: "Hero", color: "indigo" },
            { value: "video", label: "Video", color: "blue" },
            { value: "audio", label: "Audio", color: "teal" },
            { value: "raw", label: "Raw", color: "amber" },
          ],
        },
        { key: "published_on", label: "Published", type: "date" },
        { key: "verified", label: "Verified", type: "checkbox" },
      ],
    });

    const workflowStates = await adminSdk.workflows.listStates();
    const defaultStatusId = workflowStates[0]?.id;
    if (!defaultStatusId) throw new Error("Expected at least one seeded workflow state");

    const seedDocAlpha = await adminSdk.documents.create({
      spaceId: spaceMedia.id,
      kind: "article",
      title: "量子同步架构指南 Quantum Sync",
      contentMarkdown: "深度解析多端一致性与离线引擎机制。",
      tags: ["parity-hit", "core"],
      pinned: true,
    });
    const seedDocBeta = await adminSdk.documents.create({
      spaceId: spaceMedia.id,
      kind: "article",
      title: "Archive Exclude Reference",
      contentMarkdown: "Should be excluded by tag filters.",
      tags: ["parity-hit", "archived"],
      pinned: false,
    });
    const seedTask = await adminSdk.tasks.create({
      spaceId: spaceMedia.id,
      title: "Verify Media Pipeline",
      statusId: defaultStatusId,
      priority: "p2",
      dueDate: "2026-12-20",
    });
    const seedAssetHigh = await adminSdk.objects.create({
      typeId: "custom:media_asset",
      spaceId: spaceMedia.id,
      title: "Studio Reel 4K",
      summary: "Hero broadcast reel",
      data: {
        rating: 9.5,
        channels: ["hero", "video"],
        published_on: "2026-12-01",
        verified: true,
      },
    });
    await adminSdk.objects.create({
      typeId: "custom:media_asset",
      spaceId: spaceMedia.id,
      title: "Podcast Rough Cut",
      summary: "Low score clip",
      data: {
        rating: 4.0,
        channels: ["audio"],
        published_on: "2026-11-15",
        verified: false,
      },
    });

    const c1Db = await createClientSyncDb("ns_42ab_c1");
    const c2Db = await createClientSyncDb("ns_42ab_c2");
    const { sdk: c1Sdk } = createTrackedSdk(instance);
    const { sdk: c2Sdk } = createTrackedSdk(instance);
    const client1 = createManagedEngine("cli_parity_1", "ns_42ab_c1", c1Db, c1Sdk);
    const client2 = createManagedEngine("cli_parity_2", "ns_42ab_c2", c2Db, c2Sdk);

    await client1.start();
    await client2.start();
    await client1.syncNow();
    await client2.syncNow();
    expect(client1.getState().bootstrapComplete).toBe(true);
    expect(client2.getState().bootstrapComplete).toBe(true);

    const serverScopeFilter: ObjectQueryScopeFilter = {
      workspaceId: owner.workspaceId,
      allowedEntityTypes: ["*"],
    };

    const parityQueries: readonly QueryParityCase[] = [
      {
        name: "documents-tagged-and-excluded-keyset",
        ast: {
          entityTypes: ["document"],
          tags: ["parity-hit"],
          excludeTags: ["archived"],
          sort: [{ field: "pinned", dir: "desc" }],
          limit: 1,
        },
      },
      {
        name: "custom-media-asset-numeric-multiselect-bool-date",
        ast: {
          entityTypes: ["custom:media_asset"],
          filters: [
            { field: "property:rating", op: "gte", value: 8.5 },
            { field: "property:channels", op: "eq", value: "hero" },
            { field: "property:verified", op: "eq", value: true },
            { field: "property:published_on", op: "gte", value: "2026-12-01" },
          ],
          sort: [{ field: "title", dir: "asc" }],
          limit: 1,
        },
      },
      {
        name: "chinese-fts5-documents",
        ast: {
          entityTypes: ["document"],
          q: "量子同步",
          sort: [{ field: "updated_at", dir: "desc" }],
          limit: 10,
        },
      },
      {
        name: "task-priority-space-filter",
        ast: {
          entityTypes: ["task"],
          spaceIds: [spaceMedia.id],
          filters: [{ field: "status_id", op: "eq", value: defaultStatusId }],
          limit: 10,
        },
      },
    ];

    // Golden Parity Check #1 (immediately post V3 Bootstrap)
    await assertServerReplicaQueryParity(
      instance.sqlite,
      c1Db.replicaStore,
      serverScopeFilter,
      parityQueries,
    );
    await assertServerReplicaQueryParity(
      instance.sqlite,
      c2Db.replicaStore,
      serverScopeFilter,
      parityQueries,
    );

    // Take Client 1 offline and create + update custom:media_asset, stage blob, attach tag + comment.
    client1.setOnline(false);
    const offlineMediaId = asObjectId(createClientDeterministicId(ID_PREFIXES.object));
    await client1.enqueueMutation({
      op: "object.upsert",
      entityType: "custom:media_asset",
      entityId: offlineMediaId,
      payload: {
        spaceId: spaceMedia.id,
        title: "Offline Field Shoot",
        summary: "Initial offline shoot notes",
        data: {
          rating: 8.7,
          channels: ["hero", "raw"],
          published_on: "2026-12-14",
          verified: true,
        },
      },
    });
    await client1.enqueueMutation({
      op: "object.patch",
      entityType: "custom:media_asset",
      entityId: offlineMediaId,
      patch: {
        summary: "Patched offline shoot rating 9.2",
        data: {
          rating: 9.2,
          channels: ["hero", "raw"],
          published_on: "2026-12-14",
          verified: true,
        },
      },
    });
    const stagedBlob = await client1.stageOfflineAttachment({
      documentId: null,
      filename: "shoot-cover.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
    });
    const mediaTagId = asEntityTagId(createClientDeterministicId(ID_PREFIXES.entityTag));
    await client1.enqueueMutation({
      op: "relation.mutate",
      relation: "entity_tag",
      action: "attach",
      entityId: mediaTagId,
      targetType: "custom:media_asset",
      targetId: offlineMediaId,
      tagKey: "media-featured",
    });
    const mediaCommentId = asEntityCommentId(createClientDeterministicId(ID_PREFIXES.entityComment));
    await client1.enqueueMutation({
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: mediaCommentId,
      targetType: "custom:media_asset",
      targetId: offlineMediaId,
      input: {
        targetType: "custom:media_asset",
        targetId: offlineMediaId,
        anchorKind: "entity",
        bodyMarkdown: "Synced comment on custom:media_asset",
      },
    });

    // Sync Cycle 1: pushes offline object + patch + tag + comment AND uploads staged blob.
    client1.setOnline(true);
    await client1.syncNow();
    expect(client1.getState().pendingCount).toBe(0);
    expect(client1.getState().deadLetterCount).toBe(0);

    // Enqueue canonical object_blob(bind) with blobId now that attachment row is uploaded, then Sync Cycle 2.
    const objectBlobBindId = asEntityAttachmentId(
      createClientDeterministicId(ID_PREFIXES.entityAttachment),
    );
    await client1.enqueueMutation({
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      entityId: objectBlobBindId,
      blobId: stagedBlob.attachmentId,
      targetType: "custom:media_asset",
      targetId: offlineMediaId,
      role: "inline",
    });
    await client1.syncNow();
    expect(client1.getState().deadLetterCount).toBe(0);

    const serverObj = await instance.kernel.object.getObjectById(owner.workspaceId, offlineMediaId);
    expect(serverObj?.summary).toBe("Patched offline shoot rating 9.2");
    expect(serverObj?.data.rating).toBe(9.2);
    const serverBlobs = await instance.kernel.blob.listObjectBlobs(
      owner.workspaceId,
      "custom:media_asset",
      offlineMediaId,
    );
    expect(serverBlobs.map((b) => b.blobId)).toEqual([stagedBlob.attachmentId]);

    // Incremental Delta on already-bootstrapped Client 2 (NO rebootstrap reset!).
    const c2EpochBeforeDelta = (await c2Db.replicaStore.getMeta())?.syncEpoch;
    await client2.syncNow();
    expect((await c2Db.replicaStore.getMeta())?.syncEpoch).toBe(c2EpochBeforeDelta);
    expect((await c2Db.replicaStore.getEntity("custom:media_asset", offlineMediaId))?.entityId).toBe(
      offlineMediaId,
    );
    expect((await c2Db.replicaStore.getEntity("object_blob", objectBlobBindId))?.entityId).toBe(
      objectBlobBindId,
    );
    expect((await c2Db.replicaStore.getEntity("entity_comment", mediaCommentId))?.entityId).toBe(
      mediaCommentId,
    );

    // Golden Parity Check #2 (Post-Delta across Server, Client 1, Client 2, including new custom:media_asset + tags!).
    const postDeltaQueries: readonly QueryParityCase[] = [
      ...parityQueries,
      {
        name: "custom-media-asset-featured-tag-post-delta",
        ast: {
          entityTypes: ["custom:media_asset"],
          tags: ["media-featured"],
          filters: [{ field: "property:channels", op: "eq", value: "raw" }],
          limit: 10,
        },
      },
      {
        name: "seeded-and-offline-sanity-check",
        ast: {
          entityTypes: ["document", "task"],
          spaceIds: [spaceMedia.id],
          sort: [{ field: "created_at", dir: "asc" }],
          limit: 2,
        },
      },
    ];
    expect(seedDocAlpha.id).toBeDefined();
    expect(seedDocBeta.id).toBeDefined();
    expect(seedTask.id).toBeDefined();
    expect(seedAssetHigh.id).toBeDefined();

    await assertServerReplicaQueryParity(
      instance.sqlite,
      c1Db.replicaStore,
      serverScopeFilter,
      postDeltaQueries,
    );
    await assertServerReplicaQueryParity(
      instance.sqlite,
      c2Db.replicaStore,
      serverScopeFilter,
      postDeltaQueries,
    );

    // Hard-delete custom:media_asset via Sync V3 object.lifecycle and verify cascade on server AND Client 2 SQLite replica.
    await client1.enqueueMutation({
      op: "object.lifecycle",
      entityType: "custom:media_asset",
      entityId: offlineMediaId,
      transition: "hard_delete",
    });
    await client1.syncNow();
    await client2.syncNow();

    expect(await instance.kernel.object.getObjectById(owner.workspaceId, offlineMediaId)).toBeNull();
    expect(
      await instance.kernel.blob.listObjectBlobs(
        owner.workspaceId,
        "custom:media_asset",
        offlineMediaId,
      ),
    ).toEqual([]);
    expect(
      instance.sqlite
        .query<{ readonly cnt: number }, [string]>(
          "SELECT COUNT(*) AS cnt FROM entity_property_index WHERE entity_id = ?",
        )
        .get(offlineMediaId)?.cnt,
    ).toBe(0);

    expect(await c2Db.replicaStore.getEntity("custom:media_asset", offlineMediaId)).toBeNull();
    expect(await c2Db.replicaStore.getEntity("object_blob", objectBlobBindId)).toBeNull();
    expect(await c2Db.replicaStore.getEntity("entity_tag", mediaTagId)).toBeNull();
    expect(await c2Db.replicaStore.getEntity("entity_comment", mediaCommentId)).toBeNull();
    expect(
      c2Db.db
        .query<{ readonly cnt: number }, [string]>(
          "SELECT COUNT(*) AS cnt FROM local_replica_property_index WHERE entity_id = ?",
        )
        .get(offlineMediaId)?.cnt,
    ).toBe(0);
  });

  test("Task 4.2c: protected fields fail closed, multi-device alias isolation prevents cross-device overwrite, scope narrowing/trust rebootstrap isolate via CVR, and 64-bucket checksum repairs drift", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-v3-int-42c-",
      inMemory: true,
      seedMode: "structure_only",
    });
    const owner = makeOwnerPrincipal();
    const { sdk: adminSdk } = createTrackedSdk(instance);

    const spKeep = await adminSdk.spaces.create({ name: "Keep Scope Space" });
    const spDrop = await adminSdk.spaces.create({ name: "Drop Scope Space" });
    await adminSdk.objectTypes.create({
      typeId: "custom:media_asset",
      name: "Media Asset",
      pluralName: "Media Assets",
      allowAgentWrite: true,
    });

    // 1. Protected field forgery rejection + server-derived comment author/trustTier.
    const targetDoc = await adminSdk.documents.create({
      spaceId: spKeep.id,
      kind: "article",
      title: "Protected Target Doc",
      contentMarkdown: "Body",
    });
    const agentCommentRes = await instance.fetch(
      new Request("http://inkade.test/api/v1/sync/push", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "cli_forge_probe",
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mutations: [
            {
              mutationId: "mut_forge_doc_1",
              clientId: "cli_forge_probe",
              clientSeq: 1,
              partitionKey: "doc:forge",
              createdAt: new Date().toISOString(),
              op: {
                op: "object.upsert",
                entityType: "document",
                entityId: createClientDeterministicId(ID_PREFIXES.document),
                payload: {
                  spaceId: spKeep.id,
                  kind: "article",
                  title: "Forged",
                  contentMarkdown: "x",
                  tags: [],
                  pinned: false,
                  visibility: "system_hidden",
                },
              },
            },
          ],
        }),
      }),
    );
    expect(agentCommentRes.status).toBe(400);

    const { rawToken: writeTokenRaw, token: writeTokenRecord } = await adminSdk.tokens.create({
      name: "scoped-writer-42c",
      scope: {
        permission: "write",
        spaceIds: [spKeep.id, spDrop.id, DEFAULT_SPACE_IDS.daily],
        allowedEntityTypes: ["*"],
      },
    });
    const { sdk: scopedSdk } = createTrackedSdk(instance, { token: writeTokenRaw });
    const cAgentDb = await createClientSyncDb("ns_42c_agent");
    const cAgent = createManagedEngine("cli_agent_commenter", "ns_42c_agent", cAgentDb, scopedSdk);
    await cAgent.start();
    await cAgent.syncNow();
    const derivedCommentId = asEntityCommentId(
      createClientDeterministicId(ID_PREFIXES.entityComment),
    );
    await cAgent.enqueueMutation({
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: derivedCommentId,
      targetType: "document",
      targetId: targetDoc.id,
      input: {
        targetType: "document",
        targetId: targetDoc.id,
        anchorKind: "entity",
        bodyMarkdown: "Server must stamp agent_authored",
      },
    });
    await cAgent.syncNow();
    const serverComment = await instance.kernel.object.getCommentById(
      owner.workspaceId,
      derivedCommentId,
    );
    expect(serverComment?.trustTier).toBe("agent_authored");
    expect(serverComment?.authorType).toBe("agent");

    // 2. Multi-device clientId alias isolation under the same scoped token principal.
    const daily28 = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "outline",
      title: "Daily · 2099-12-28",
      dailyDate: "2099-12-28",
      contentMarkdown: "",
    });
    const daily29 = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "outline",
      title: "Daily · 2099-12-29",
      dailyDate: "2099-12-29",
      contentMarkdown: "",
    });
    const devADb = await createClientSyncDb("ns_42c_devA");
    const devBDb = await createClientSyncDb("ns_42c_devB");
    const devA = createManagedEngine("device-A", "ns_42c_devA", devADb, scopedSdk);
    const devB = createManagedEngine("device-B", "ns_42c_devB", devBDb, scopedSdk);
    await devA.start();
    await devB.start();
    await devA.syncNow();
    await devB.syncNow();

    const sharedTempDailyId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    await devA.enqueueMutation({
      op: "object.upsert",
      entityType: "document",
      entityId: sharedTempDailyId,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.daily,
        kind: "outline",
        title: "Daily · 2099-12-28",
        dailyDate: "2099-12-28",
        contentMarkdown: "",
        tags: [],
        pinned: false,
      },
    });
    await devB.enqueueMutation({
      op: "object.upsert",
      entityType: "document",
      entityId: sharedTempDailyId,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.daily,
        kind: "outline",
        title: "Daily · 2099-12-29",
        dailyDate: "2099-12-29",
        contentMarkdown: "",
        tags: [],
        pinned: false,
      },
    });
    await devA.syncNow();
    await devB.syncNow();

    const principalActorScope = {
      kind: "token" as const,
      tokenId: writeTokenRecord.id,
      tokenName: writeTokenRecord.name,
      workspaceId: owner.workspaceId,
      scope: writeTokenRecord.scope,
      actorType: "agent" as const,
      actorId: writeTokenRecord.id,
    };
    const aliasesA = await instance.kernel.syncAudit.listClientAliases(
      owner.workspaceId,
      buildClientAliasKey(principalActorScope, "device-A"),
    );
    const aliasesB = await instance.kernel.syncAudit.listClientAliases(
      owner.workspaceId,
      buildClientAliasKey(principalActorScope, "device-B"),
    );
    expect(aliasesA.find((a) => a.clientEntityId === sharedTempDailyId)?.canonicalEntityId).toBe(
      daily28.id,
    );
    expect(aliasesB.find((a) => a.clientEntityId === sharedTempDailyId)?.canonicalEntityId).toBe(
      daily29.id,
    );

    // Follow-up patches from each device isolate cleanly without cross-device corruption.
    await devA.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: daily28.id,
      patch: { title: "Daily · 2099-12-28 · Device A" },
    });
    await devB.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: daily29.id,
      patch: { title: "Daily · 2099-12-29 · Device B" },
    });
    await devA.syncNow();
    await devB.syncNow();
    expect((await adminSdk.documents.get(daily28.id)).title).toBe("Daily · 2099-12-28 · Device A");
    expect((await adminSdk.documents.get(daily29.id)).title).toBe("Daily · 2099-12-29 · Device B");

    // 3. Scope narrowing: Mode C CVR evicts spDrop custom:media_asset, then allowedTrustTiers triggers rebootstrap.
    const objKeep = await adminSdk.objects.create({
      typeId: "custom:media_asset",
      spaceId: spKeep.id,
      title: "Keep Asset",
      summary: "Keep",
      data: {},
    });
    const objDrop = await adminSdk.objects.create({
      typeId: "custom:media_asset",
      spaceId: spDrop.id,
      title: "Drop Asset",
      summary: "Drop",
      data: {},
    });
    const narrowDb = await createClientSyncDb("ns_42c_narrow");
    const { sdk: narrowSdk, requests: narrowReqs, clearRequests: clearNarrowReqs } = createTrackedSdk(
      instance,
      { token: writeTokenRaw },
    );
    const narrowEngine = createManagedEngine("cli_narrow_cvr", "ns_42c_narrow", narrowDb, narrowSdk);
    await narrowEngine.start();
    await narrowEngine.syncNow();
    expect((await narrowDb.replicaStore.getEntity("custom:media_asset", objDrop.id))?.entityId).toBe(
      objDrop.id,
    );
    expect((await narrowDb.replicaStore.getEntity("entity_comment", derivedCommentId))?.entityId).toBe(
      derivedCommentId,
    );

    await adminSdk.tokens.update(writeTokenRecord.id, {
      scope: {
        permission: "write",
        spaceIds: [spKeep.id],
        allowedEntityTypes: ["*"],
      },
    });
    clearNarrowReqs();
    await narrowEngine.syncNow();
    const cvrPayloads = parseJsonRequests(narrowReqs, "/api/v1/sync/pull");
    const sentCvr = cvrPayloads.some(
      (p) =>
        typeof p === "object" &&
        p !== null &&
        "mode" in p &&
        (p as { readonly mode?: unknown }).mode === "cvr_reconcile",
    );
    expect(sentCvr).toBe(true);
    expect(await narrowDb.replicaStore.getEntity("custom:media_asset", objDrop.id)).toBeNull();
    expect((await narrowDb.replicaStore.getEntity("custom:media_asset", objKeep.id))?.entityId).toBe(
      objKeep.id,
    );

    await adminSdk.tokens.update(writeTokenRecord.id, {
      scope: {
        permission: "write",
        spaceIds: [spKeep.id],
        allowedEntityTypes: ["*"],
        allowedTrustTiers: ["owner_authored"],
      },
    });
    await narrowEngine.syncNow();
    expect((await narrowDb.replicaStore.getEntity("document", targetDoc.id))?.entityId).toBe(
      targetDoc.id,
    );
    expect(await narrowDb.replicaStore.getEntity("entity_comment", derivedCommentId)).toBeNull();

    // 4. 64-bucket checksum drift self-heal repair: missing entity restored + phantom entity removed.
    const { rawToken: repairTokRaw } = await adminSdk.tokens.create({
      name: "checksum-repair-tok",
      scope: { permission: "write", spaceIds: "*", allowedEntityTypes: ["*"] },
    });
    const { sdk: repairSdk } = createTrackedSdk(instance, { token: repairTokRaw });
    const repairDb = await createClientSyncDb("ns_42c_repair");
    const repairEngine = createManagedEngine("cli_checksum_repair", "ns_42c_repair", repairDb, repairSdk, {
      checksumCooldownMs: 0,
    });
    await repairEngine.start();
    await repairEngine.syncNow();

    const preRepairDoc = await repairDb.replicaStore.getEntity("document", targetDoc.id);
    if (!preRepairDoc) throw new Error("Expected targetDoc in replica before checksum corruption");
    await repairDb.exec.run("DELETE FROM local_replica_entities WHERE entity_id = ?", [targetDoc.id]);
    const phantomDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    await repairDb.exec.run(
      `INSERT INTO local_replica_entities (
         entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
         sync_seq, version, updated_at, data_json, oversize
       ) VALUES (?, 'document', ?, ?, 'document', ?, ?, 1, '2026-12-10T00:00:00.000Z', ?, 0)`,
      [
        `document:${phantomDocId}`,
        phantomDocId,
        spKeep.id,
        phantomDocId,
        preRepairDoc.syncSeq,
        JSON.stringify({ id: phantomDocId, spaceId: spKeep.id, title: "Phantom" }),
      ],
    );
    expect(await repairDb.replicaStore.getEntity("document", targetDoc.id)).toBeNull();

    const repairOutcome = await repairEngine.verifyAndRepairReplica();
    expect(repairOutcome.driftedBuckets).toBeGreaterThanOrEqual(1);
    expect(repairOutcome.repaired).toBe(true);
    expect((await repairDb.replicaStore.getEntity("document", targetDoc.id))?.entityId).toBe(
      targetDoc.id,
    );
    expect(await repairDb.replicaStore.getEntity("document", phantomDocId)).toBeNull();
  });

  test("Task 4.2d: 100 dynamic custom:dyn_001..custom:dyn_100 create/delete cycles (65+ concurrent active across CVR) keep ENTITY_TYPE_MANIFEST_HASH constant with 0 HTTP 400s and 0 manifest-mismatch resets", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-v3-int-42d-",
      inMemory: true,
      seedMode: "structure_only",
    });
    const { sdk: adminSdk } = createTrackedSdk(instance);
    const spMain = await adminSdk.spaces.create({ name: "Dyn Main" });
    const spExtra = await adminSdk.spaces.create({ name: "Dyn Extra" });

    const { rawToken: dynTokRaw, token: dynTokenRecord } = await adminSdk.tokens.create({
      name: "dyn-100-runner",
      scope: {
        permission: "admin",
        spaceIds: [spMain.id, spExtra.id],
        allowedEntityTypes: ["*"],
        allowGovernanceMutation: true,
        denyHardDelete: false,
      },
    });
    const { sdk: clientSdk, requests: allRequests } = createTrackedSdk(instance, {
      token: dynTokRaw,
    });
    const dynDb = await createClientSyncDb("ns_42d_100");
    const dynEngine = createManagedEngine("cli_dyn_100", "ns_42d_100", dynDb, clientSdk);
    await dynEngine.start();
    await dynEngine.syncNow();

    const initialMeta = await dynDb.replicaStore.getMeta();
    const initialEpoch = initialMeta?.syncEpoch ?? "";
    expect(initialEpoch.length).toBeGreaterThan(0);

    let lastSchemaVersion = initialMeta?.workspaceSchemaVersion ?? 0;
    const activeCreated: { readonly typeId: CustomEntityType; readonly objId: ObjectId }[] = [];
    const syncCheckpoints = new Set([1, 20, 45, 68, 85, 100]);
    let peakActiveCustomTypes = 0;

    for (let i = 1; i <= 100; i += 1) {
      const suffix = String(i).padStart(3, "0");
      const typeId: CustomEntityType = `custom:dyn_${suffix}`;
      const objId = asObjectId(createClientDeterministicId(ID_PREFIXES.object));

      const createPushRes = await adminSdk.sync.push(
        makeRawPushRequest("cli_dyn_admin", [
          makeRawSyncPushEnvelope("cli_dyn_admin", `type:${typeId}`, {
            op: "object.upsert",
            entityType: "object_type",
            entityId: typeId,
            payload: {
              name: `Dyn ${suffix}`,
              pluralName: `Dyns ${suffix}`,
              allowAgentWrite: true,
            },
          }),
          makeRawSyncPushEnvelope("cli_dyn_admin", `obj:${objId}`, {
            op: "object.upsert",
            entityType: typeId,
            entityId: objId,
            payload: {
              spaceId: spMain.id,
              title: `Instance ${suffix}`,
              summary: `Dynamic cycle ${i} ${"D".repeat(320)}`,
              data: {},
            },
          }),
        ]),
      );
      expect(createPushRes.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);
      expect(createPushRes.results.every((r) => r.status === "applied")).toBe(true);
      const nextVer = createPushRes.workspaceSchemaVersion ?? -1;
      expect(nextVer).toBeGreaterThan(lastSchemaVersion);
      lastSchemaVersion = nextVer;

      activeCreated.push({ typeId, objId });
      if (activeCreated.length > peakActiveCustomTypes) {
        peakActiveCustomTypes = activeCreated.length;
      }

      // Hold 68 concurrent active custom:* types at peak (exceeding old 50-type limit), then roll-delete earlier types.
      if (activeCreated.length > 68) {
        const oldest = activeCreated.shift();
        if (oldest) {
          const delRes = await adminSdk.sync.push(
            makeRawPushRequest("cli_dyn_admin", [
              makeRawSyncPushEnvelope("cli_dyn_admin", `obj:${oldest.objId}`, {
                op: "object.lifecycle",
                entityType: oldest.typeId,
                entityId: oldest.objId,
                transition: "hard_delete",
              }),
              makeRawSyncPushEnvelope("cli_dyn_admin", `type:${oldest.typeId}`, {
                op: "object.lifecycle",
                entityType: "object_type",
                entityId: oldest.typeId,
                transition: "delete",
              }),
            ]),
          );
          expect(delRes.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);
          expect(delRes.results.every((r) => r.status === "applied")).toBe(true);
          const delVer = delRes.workspaceSchemaVersion ?? -1;
          expect(delVer).toBeGreaterThan(lastSchemaVersion);
          lastSchemaVersion = delVer;
        }
      }

      if (syncCheckpoints.has(i)) {
        await dynEngine.syncNow();
        expect(dynEngine.getState().deadLetterCount).toBe(0);
        if (i === 68) {
          // Force Mode C CVR with all 68 concurrent custom:dyn_* root groups over HTTP + verify paginated cursor schema!
          await adminSdk.tokens.update(dynTokenRecord.id, {
            scope: {
              permission: "admin",
              spaceIds: [spMain.id],
              allowedEntityTypes: ["*"],
              allowGovernanceMutation: true,
              denyHardDelete: false,
            },
          });
          await dynEngine.syncNow();
          const bootPage1 = await clientSdk.sync.pull({
            clientId: "cli_dyn_cursor_probe",
            minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            mode: "bootstrap_full",
            lastSyncSeq: 0,
            maxBytes: 16 * 1024,
          });
          expect(bootPage1.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);
          expect(bootPage1.nextCursor).not.toBeNull();
          if (bootPage1.nextCursor) {
            const bootPage2 = await clientSdk.sync.pull({
              clientId: "cli_dyn_cursor_probe",
              minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              mode: "bootstrap_full",
              lastSyncSeq: 0,
              cursor: bootPage1.nextCursor,
            });
            expect(bootPage2.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);
          }
        }
      }
    }

    expect(peakActiveCustomTypes).toBeGreaterThanOrEqual(65);

    // Delete remaining active types so all 100 custom:dyn_001..custom:dyn_100 are both created and deleted.
    while (activeCreated.length > 0) {
      const remaining = activeCreated.shift();
      if (!remaining) continue;
      const cleanupRes = await adminSdk.sync.push(
        makeRawPushRequest("cli_dyn_admin", [
          makeRawSyncPushEnvelope("cli_dyn_admin", `obj:${remaining.objId}`, {
            op: "object.lifecycle",
            entityType: remaining.typeId,
            entityId: remaining.objId,
            transition: "hard_delete",
          }),
          makeRawSyncPushEnvelope("cli_dyn_admin", `type:${remaining.typeId}`, {
            op: "object.lifecycle",
            entityType: "object_type",
            entityId: remaining.typeId,
            transition: "delete",
          }),
        ]),
      );
      expect(cleanupRes.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);
      expect(cleanupRes.results.every((r) => r.status === "applied")).toBe(true);
      const cleanupVer = cleanupRes.workspaceSchemaVersion ?? -1;
      expect(cleanupVer).toBeGreaterThan(lastSchemaVersion);
      lastSchemaVersion = cleanupVer;
    }

    await dynEngine.syncNow();
    const finalMeta = await dynDb.replicaStore.getMeta();
    expect(finalMeta?.workspaceSchemaVersion).toBe(lastSchemaVersion);
    expect(finalMeta?.syncEpoch).toBe(initialEpoch);

    const badValidationReqs = allRequests.filter(
      (r) => r.url.includes("/api/v1/sync/") && r.status === 400,
    );
    expect(badValidationReqs).toEqual([]);

    const cvrRequestsSent = parseJsonRequests(allRequests, "/api/v1/sync/pull").filter(
      (body) =>
        typeof body === "object" &&
        body !== null &&
        "mode" in body &&
        (body as { readonly mode?: unknown }).mode === "cvr_reconcile",
    );
    expect(cvrRequestsSent.length).toBeGreaterThanOrEqual(1);
    const maxCvrRootsCount = Math.max(
      ...cvrRequestsSent.map((body) => {
        const cvr = (body as { readonly cvrRoots?: { readonly roots?: readonly unknown[] } }).cvrRoots;
        return Array.isArray(cvr?.roots) ? cvr.roots.length : 0;
      }),
    );
    expect(maxCvrRootsCount).toBeGreaterThan(60);

    const diagnostics = await dynEngine.listDiagnostics();
    const manifestResetDiags = diagnostics.filter(
      (d) =>
        d.message.includes("manifest_mismatch") ||
        d.message.includes("Resetting replica for rebootstrap"),
    );
    expect(manifestResetDiags).toEqual([]);
  });
});
