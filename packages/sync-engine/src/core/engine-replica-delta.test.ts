import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityCommentId,
  asEntityTagId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type OpenEntityType,
  type SyncPullResponse,
  type SyncPushResponse,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
  type LocalReplicaStore,
  type OutboxMutationRecord,
  type StoredSyncEntity,
  type SyncReplicaDeltaEvent,
  type SyncTransport,
} from "../index.ts";
import { evictColdReplicaDocuments } from "./quota-eviction.ts";
import { SqliteReplicaStore, type SqliteExecutor } from "../sqlite-adapter.ts";

const NOW_ISO = "2026-12-10T00:00:00.000Z";
const SPC_A = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");

function createReadyMeta(lastSeq = 10, lastChecksumAt: number | null = Date.now()) {
  return {
    key: "primary" as const,
    syncEpoch: "evt_delta_epoch",
    lastSeq,
    scopeHash: "scope_delta",
    bootstrapComplete: true,
    bootstrapPhase: "ready" as const,
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt,
    lastPullAt: null,
    lastPushAt: null,
    serverInstanceId: "srv_delta",
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    workspaceSchemaVersion: 1,
  };
}

function makeDocStored(
  id: string,
  syncSeq: number,
  version: number | null,
  overrides: Partial<Record<string, unknown>> = {},
): StoredSyncEntity {
  const title = typeof overrides["title"] === "string" ? overrides["title"] : `Title ${id}`;
  const updatedAt =
    typeof overrides["updatedAt"] === "string" ? overrides["updatedAt"] : NOW_ISO;
  return {
    key: `document:${id}`,
    entityType: "document",
    entityId: id,
    spaceId: SPC_A,
    scopeRootType: "document",
    scopeRootId: id,
    syncSeq,
    version,
    updatedAt,
    data: {
      id,
      spaceId: SPC_A,
      kind: "article",
      visibility: "user",
      title,
      contentMarkdown: `# ${title}`,
      contentText: title,
      tags: [],
      version: version ?? 1,
      updatedAt,
      ...overrides,
    },
  };
}

function createBunExecutor(db: Database): SqliteExecutor {
  return {
    exec: (sql) => {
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
  };
}

function createDeltaTestEngine(options: {
  readonly namespace: string;
  readonly replicaStore?: LocalReplicaStore | undefined;
  readonly outboxStore?: MemoryOutboxStore | undefined;
  readonly transport?: Partial<SyncTransport> | undefined;
  readonly localDebounceMs?: number | undefined;
}) {
  const replica = options.replicaStore ?? new MemoryReplicaStore(options.namespace);
  const outbox = options.outboxStore ?? new MemoryOutboxStore(options.namespace);
  const transport: SyncTransport = {
    push:
      options.transport?.push ??
      ((req) =>
        Promise.resolve<SyncPushResponse>({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "evt_delta_epoch",
          serverCurrentSeq: 10,
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            status: "applied",
            syncSeq: 11,
            newVersion: 1,
          })),
          workspaceSchemaVersion: 1,
        })),
    pull:
      options.transport?.pull ??
      ((req) =>
        Promise.resolve<SyncPullResponse>({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_delta",
          syncEpoch: "evt_delta_epoch",
          serverCurrentSeq: req.lastSyncSeq,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
          ...(req.mode === "bootstrap_hot" || req.mode === "bootstrap_full"
            ? { bootstrapStartSeq: req.lastSyncSeq }
            : {}),
          scopeHash: "scope_delta",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: req.lastSyncSeq,
        })),
    checksums:
      options.transport?.checksums ??
      ((req) =>
        Promise.resolve({
          syncEpoch: req.syncEpoch,
          serverCurrentSeq: req.clientSyncSeq,
          stale: false,
          buckets: [],
        })),
    uploadBlobChunk:
      options.transport?.uploadBlobChunk ??
      (() => Promise.reject(new Error("uploadBlobChunk unused"))),
    getOversizeEntity:
      options.transport?.getOversizeEntity ??
      (() => Promise.reject(new Error("getOversizeEntity unused"))),
    uploadAttachment:
      options.transport?.uploadAttachment ??
      (() => Promise.reject(new Error("uploadAttachment unused"))),
  };

  const engine = new SyncEngine({
    namespace: options.namespace,
    replicaStore: replica,
    outboxStore: outbox,
    transport,
    initialOnline: true,
    namespaceProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    localDebounceMs: options.localDebounceMs ?? 100,
    fallbackPullIntervalMs: 0,
  });

  return { engine, replica, outbox };
}

describe("Task 2.2 SyncEngine.subscribeReplicaDelta single-point observation proxy", () => {
  test("pull upserts emit exact upserts and cascade tombstones emit full child deletes on SQLite & Memory", async () => {
    for (const kind of ["memory", "sqlite"] as const) {
      const db = kind === "sqlite" ? new Database(":memory:") : null;
      const replica = db
        ? new SqliteReplicaStore(createBunExecutor(db), `ns_delta_${kind}`)
        : new MemoryReplicaStore(`ns_delta_${kind}`);

      await replica.putMeta(createReadyMeta(10));
      const docCascadeId = asDocumentId("doc_cascade_delta");
      const nodeId = asOutlineNodeId("nod_cascade_delta");
      const attId = asAttachmentId("att_cascade_delta");
      const commentId = asEntityCommentId("cmt_cascade_delta");

      await replica.applyEntriesMonotonic([
        makeDocStored(docCascadeId, 8, 1),
        {
          key: `outline_node:${nodeId}`,
          entityType: "outline_node",
          entityId: nodeId,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: docCascadeId,
          syncSeq: 9,
          version: null,
          updatedAt: NOW_ISO,
          data: { id: nodeId, documentId: docCascadeId, parentId: null, contentMarkdown: "Node" },
        },
        {
          key: `attachment_meta:${attId}`,
          entityType: "attachment_meta",
          entityId: attId,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: docCascadeId,
          syncSeq: 9,
          version: null,
          updatedAt: NOW_ISO,
          data: { id: attId, documentId: docCascadeId },
        },
        {
          key: `entity_comment:${commentId}`,
          entityType: "entity_comment",
          entityId: commentId,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: docCascadeId,
          syncSeq: 10,
          version: null,
          updatedAt: NOW_ISO,
          data: { id: commentId, targetType: "document", targetId: docCascadeId, body: "Hi" },
        },
      ]);

      let pullTurn = 0;
      const { engine } = createDeltaTestEngine({
        namespace: `ns_delta_${kind}`,
        replicaStore: replica,
        transport: {
          pull: (req) => {
            pullTurn += 1;
            if (pullTurn === 1) {
              return Promise.resolve({
                protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
                entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                workspaceSchemaVersion: 1,
                serverInstanceId: "srv_delta",
                syncEpoch: "evt_delta_epoch",
                serverCurrentSeq: 12,
                scopeHash: "scope_delta",
                entries: [
                  {
                    syncSeq: 11,
                    op: "put",
                    entityType: "document",
                    entityId: "doc_pulled_new",
                    spaceId: SPC_A,
                    scopeRootType: "document",
                    scopeRootId: "doc_pulled_new",
                    data: makeDocStored("doc_pulled_new", 11, 1).data,
                  },
                  {
                    syncSeq: 12,
                    op: "del",
                    entityType: "document",
                    entityId: docCascadeId,
                    spaceId: SPC_A,
                    scopeRootType: "document",
                    scopeRootId: docCascadeId,
                  },
                ],
                hasMore: false,
                nextCursor: null,
                appliedSeq: 12,
                bootstrapStartSeq: null,
                rebootstrapRequired: false,
                rebootstrapReason: null,
              });
            }
            return Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 1,
              serverInstanceId: "srv_delta",
              syncEpoch: "evt_delta_epoch",
              serverCurrentSeq: req.lastSyncSeq,
              scopeHash: "scope_delta",
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: req.lastSyncSeq,
              bootstrapStartSeq: null,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            });
          },
        },
      });

      const events: SyncReplicaDeltaEvent[] = [];
      const unsub = engine.subscribeReplicaDelta((ev) => events.push(ev));
      try {
        await engine.start();
        await engine.syncNow();

        expect(events.length).toBe(1);
        const first = events[0];
        expect(first?.source).toBe("apply");
        expect(first?.reset).toBe(false);
        expect(first?.upserts).toEqual([{ entityType: "document", entityId: "doc_pulled_new" }]);

        const sortRefs = (
          refs: readonly { readonly entityType: OpenEntityType; readonly entityId: string }[],
        ) =>
          [...refs].sort((a, b) =>
            `${a.entityType}:${a.entityId}`.localeCompare(`${b.entityType}:${b.entityId}`),
          );
        expect(sortRefs(first?.deletes ?? [])).toEqual(
          sortRefs([
            { entityType: "document", entityId: docCascadeId },
            { entityType: "outline_node", entityId: nodeId },
            { entityType: "attachment_meta", entityId: attId },
            { entityType: "entity_comment", entityId: commentId },
          ]),
        );

        // After unsubscribe, subsequent pulls deliver 0 events
        unsub();
        await engine.syncNow();
        expect(events.length).toBe(1);
      } finally {
        await engine.stop();
        db?.close();
      }
    }
  });

  test("rebase reject optimistic delete, conflict resolution, and dead-letter discard all emit SyncReplicaDeltaEvent", async () => {
    const taskRejectedId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const tagRejectedId = asEntityTagId("etg_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const docConflictId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const docDlqId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA2");

    const replica = new MemoryReplicaStore("ns_delta_rebase_dlq");
    const outbox = new MemoryOutboxStore("ns_delta_rebase_dlq");
    await replica.putMeta(createReadyMeta(10));

    // Seed optimistic syncSeq=0 entities & existing conflict doc
    await replica.applyEntriesMonotonic([
      {
        key: `task:${taskRejectedId}`,
        entityType: "task",
        entityId: taskRejectedId,
        spaceId: SPC_A,
        scopeRootType: "task",
        scopeRootId: taskRejectedId,
        syncSeq: 0,
        version: null,
        updatedAt: NOW_ISO,
        data: { id: taskRejectedId, spaceId: SPC_A, title: "Optimistic Task" },
      },
      {
        key: `entity_tag:${tagRejectedId}`,
        entityType: "entity_tag",
        entityId: tagRejectedId,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: docConflictId,
        syncSeq: 0,
        version: null,
        updatedAt: NOW_ISO,
        data: {
          id: tagRejectedId,
          entityType: "document",
          entityId: docConflictId,
          tagKey: "temp",
        },
      },
      makeDocStored(docDlqId, 0, null),
      makeDocStored(docConflictId, 10, 2, { title: "Server V2", contentMarkdown: "server md" }),
    ]);

    await outbox.enqueue({
      mutationId: "mut_reject_optimistic_task",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: `tsk:${taskRejectedId}`,
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: taskRejectedId,
        payload: { spaceId: SPC_A, title: "Optimistic Task" },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outbox.enqueue({
      mutationId: "mut_reject_optimistic_rel",
      clientId: "cli_1",
      clientSeq: 2,
      partitionKey: `doc:${docConflictId}`,
      dependsOn: [],
      op: {
        op: "relation.mutate",
        relation: "entity_tag",
        action: "attach",
        entityId: tagRejectedId,
        targetType: "document",
        targetId: docConflictId,
        tagKey: "temp",
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    await outbox.putDeadLetter({
      mutationId: "mut_dlq_optimistic",
      clientId: "cli_1",
      clientSeq: 3,
      partitionKey: `doc:${docDlqId}`,
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: docDlqId,
        payload: { spaceId: SPC_A, kind: "article", title: "Dead", contentMarkdown: "# Dead" },
      },
      errorCode: "VALIDATION_ERROR",
      errorMessage: "Permanent error",
      failedAt: NOW_ISO,
      retryable: false,
      groupId: null,
      derivedFromMutationId: null,
    });

    const seedConflictMutation = (id: string, seq: number): OutboxMutationRecord => ({
      mutationId: id,
      clientId: "cli_1",
      clientSeq: seq,
      partitionKey: `doc:${docConflictId}`,
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: docConflictId,
        baseVersion: 1,
        baseContentSha256: sha256Hex("base"),
        contentMarkdown: "local edit",
        contentSha256: sha256Hex("local edit"),
        referencedAttachmentIds: [],
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      conflictDetail: {
        entityId: docConflictId,
        serverVersion: 2,
        serverContentMarkdown: "server md",
        localContentMarkdown: "local edit",
        baseVersion: 1,
        reason: "VERSION_CONFLICT",
        detectedAt: NOW_ISO,
      },
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    });
    await outbox.enqueue(seedConflictMutation("mut_conf_accept", 4));
    await outbox.enqueue(seedConflictMutation("mut_conf_merge", 5));
    await outbox.enqueue(seedConflictMutation("mut_conf_dup", 6));

    const { engine } = createDeltaTestEngine({
      namespace: "ns_delta_rebase_dlq",
      replicaStore: replica,
      outboxStore: outbox,
      transport: {
        push: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "evt_delta_epoch",
            serverCurrentSeq: 10,
            results: req.mutations.map((m) => ({
              mutationId: m.mutationId,
              status: "rejected",
              errorCode: "FORBIDDEN",
              errorMessage: "Rejected permanently",
              retryable: false,
            })),
            workspaceSchemaVersion: 1,
          }),
      },
    });

    const events: SyncReplicaDeltaEvent[] = [];
    engine.subscribeReplicaDelta((ev) => events.push(ev));

    try {
      await engine.start();

      // 1) Push rejected non-retryable without server entity triggers pruneDiscardedNonDailyOptimistic -> delete_root & delete
      await engine.syncNow();
      expect(
        events.some(
          (e) =>
            e.source === "delete_root" &&
            e.deletes.some((d) => d.entityType === "task" && d.entityId === taskRejectedId),
        ),
      ).toBe(true);
      expect(
        events.some(
          (e) =>
            e.source === "delete" &&
            e.deletes.some((d) => d.entityType === "entity_tag" && d.entityId === tagRejectedId),
        ),
      ).toBe(true);

      // 2) Conflict resolutions (accept_server, manual_merge, duplicate_as_new) emit "apply" deltas
      events.length = 0;
      await engine.resolveConflictAcceptServer("mut_conf_accept");
      expect(events.some((e) => e.source === "apply" && e.upserts[0]?.entityId === docConflictId)).toBe(
        true,
      );

      events.length = 0;
      await engine.resolveConflictManualMerge("mut_conf_merge", "merged md");
      expect(events.some((e) => e.source === "apply" && e.upserts[0]?.entityId === docConflictId)).toBe(
        true,
      );

      events.length = 0;
      await engine.resolveConflictDuplicateAsNew("mut_conf_dup", {
        spaceId: SPC_A,
        title: "Duplicate Copy",
        kind: "article",
      });
      expect(
        events.some(
          (e) =>
            e.source === "apply" &&
            e.upserts.some((u) => u.entityType === "document" && u.entityId !== docConflictId),
        ),
      ).toBe(true);

      // 3) Dead-letter discard prunes optimistic local doc -> delete_root
      events.length = 0;
      await engine.discardDeadLetter("mut_dlq_optimistic");
      expect(events).toEqual([
        {
          upserts: [],
          deletes: [{ entityType: "document", entityId: docDlqId }],
          reset: false,
          source: "delete_root",
        },
      ]);
    } finally {
      await engine.stop();
    }
  });

  test("checksum phantom delete, quota eviction deleteByRoot, clearAll, selfHealReset & listener throw isolation", async () => {
    const replica = new MemoryReplicaStore("ns_delta_sys");
    await replica.putMeta(createReadyMeta(10, null));
    const docPhantomId = asDocumentId("doc_phantom_checksum");
    const docColdOld = asDocumentId("doc_cold_old");
    const docColdKeep = asDocumentId("doc_cold_keep");

    await replica.applyEntriesMonotonic([
      makeDocStored(docPhantomId, 5, 1, { updatedAt: "2026-12-01T00:00:00.000Z" }),
      makeDocStored(docColdOld, 6, 1, { updatedAt: "2026-12-02T00:00:00.000Z" }),
      makeDocStored(docColdKeep, 7, 1, { updatedAt: "2026-12-03T00:00:00.000Z", pinned: true }),
    ]);

    let mode: "normal" | "checksum" | "quota_pull" | "revoke" = "checksum";
    let quotaFailRemaining = 0;
    const origApply = replica.applyEntriesMonotonic.bind(replica);
    replica.applyEntriesMonotonic = async (entries, deletes, meta) => {
      if (quotaFailRemaining > 0) {
        quotaFailRemaining -= 1;
        const quotaErr = new Error("Storage quota exceeded");
        quotaErr.name = "QuotaExceededError";
        throw quotaErr;
      }
      return origApply(entries, deletes, meta);
    };

    const { engine } = createDeltaTestEngine({
      namespace: "ns_delta_sys",
      replicaStore: replica,
      transport: {
        checksums: async (req) => {
          const serverBuckets = await (async () => {
            const tmp = new MemoryReplicaStore("tmp");
            await tmp.applyEntriesMonotonic([
              makeDocStored(docColdOld, 6, 1),
              makeDocStored(docColdKeep, 7, 1),
            ]);
            return tmp.computeLocalBucketChecksums();
          })();
          return {
            syncEpoch: req.syncEpoch,
            serverCurrentSeq: req.clientSyncSeq,
            stale: false,
            buckets: serverBuckets,
          };
        },
        pull: (req) => {
          if (mode === "checksum" && req.bucketFilter) {
            return Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 1,
              serverInstanceId: "srv_delta",
              syncEpoch: "evt_delta_epoch",
              serverCurrentSeq: 10,
              scopeHash: "scope_delta",
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: 10,
              bootstrapStartSeq: null,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            });
          }
          if (mode === "quota_pull") {
            return Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 1,
              serverInstanceId: "srv_delta",
              syncEpoch: "evt_delta_epoch",
              serverCurrentSeq: 11,
              scopeHash: "scope_delta",
              entries: [
                {
                  syncSeq: 11,
                  op: "put",
                  entityType: "document",
                  entityId: "doc_quota_arrived",
                  spaceId: SPC_A,
                  scopeRootType: "document",
                  scopeRootId: "doc_quota_arrived",
                  data: makeDocStored("doc_quota_arrived", 11, 1).data,
                },
              ],
              hasMore: false,
              nextCursor: null,
              appliedSeq: 11,
              bootstrapStartSeq: null,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            });
          }
          if (mode === "revoke") {
            const err = new Error("Token revoked") as Error & { status: number; code: string };
            err.status = 401;
            err.code = "TOKEN_REVOKED";
            return Promise.reject(err);
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_delta",
            syncEpoch: "evt_delta_epoch",
            serverCurrentSeq: req.lastSyncSeq,
            scopeHash: "scope_delta",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: req.lastSyncSeq,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        },
      },
    });

    const received: SyncReplicaDeltaEvent[] = [];
    // First listener throws to verify full isolation of second listener & engine cycle
    engine.subscribeReplicaDelta(() => {
      throw new Error("Subscriber failure must not abort engine");
    });
    engine.subscribeReplicaDelta((ev) => received.push(ev));

    try {
      await engine.start();

      // 1) Checksum phantom delete
      await engine.verifyAndRepairReplica();
      expect(received).toEqual([
        {
          upserts: [],
          deletes: [{ entityType: "document", entityId: docPhantomId }],
          reset: false,
          source: "apply",
        },
      ]);

      // 2) Quota eviction via deleteByRoot during quota-degraded pull apply:
      // Ensure > DEFAULT_MAX_WARM_DOCS (200) cold docs so level-2 evictColdReplicaDocuments triggers deleteByRoot
      const extraCold: StoredSyncEntity[] = [];
      for (let i = 0; i < 200; i += 1) {
        extraCold.push(
          makeDocStored(`doc_cold_pad_${i}`, 20 + i, 1, {
            updatedAt: `2026-12-04T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
          }),
        );
      }
      await replica.applyEntriesMonotonic(extraCold);

      received.length = 0;
      mode = "quota_pull";
      quotaFailRemaining = 2;
      await engine.syncNow();
      expect(
        received.some(
          (e) =>
            e.source === "delete_root" &&
            e.deletes.some((d) => d.entityType === "document" && d.entityId === docColdOld),
        ),
      ).toBe(true);
      expect(
        received.some(
          (e) =>
            e.source === "apply" &&
            e.upserts.some((u) => u.entityId === "doc_quota_arrived"),
        ),
      ).toBe(true);

      // 3) rebuildReplicaOnly -> selfHealReset
      received.length = 0;
      mode = "normal";
      await engine.rebuildReplicaOnly();
      expect(received).toEqual([
        {
          upserts: [],
          deletes: [],
          reset: true,
          source: "self_heal_reset",
        },
      ]);

      // 4) token_revoked -> clearAll
      received.length = 0;
      mode = "revoke";
      await engine.syncNow();
      expect(received).toEqual([
        {
          upserts: [],
          deletes: [],
          reset: true,
          source: "clear",
        },
      ]);
    } finally {
      await engine.stop();
    }
  });
});

describe("evictColdReplicaDocuments boundary rules", () => {
  test("skips pinned docs, honors exact maxWarmDocs, falls back across timestamps/syncSeq/entityId, and ignores non-object data", async () => {
    const replica = new MemoryReplicaStore("ns_evict_unit");
    const makeRaw = (
      id: string,
      syncSeq: number,
      updatedAt: string,
      data: Record<string, unknown> | null,
    ): StoredSyncEntity => ({
      key: `document:${id}`,
      entityType: "document",
      entityId: id,
      spaceId: SPC_A,
      scopeRootType: "document",
      scopeRootId: id,
      syncSeq,
      version: 1,
      updatedAt,
      data,
    });

    await replica.applyEntriesMonotonic([
      makeDocStored("doc_pin", 1, 1, { pinned: true, updatedAt: "2020-01-01T00:00:00.000Z" }),
      makeRaw("doc_null", 2, "invalid", null),
      makeRaw("doc_data_date", 3, "invalid", { id: "doc_data_date", updatedAt: "2026-01-01T00:00:00.000Z" }),
      makeRaw("doc_seq_tie_b", 5, "invalid", { id: "doc_seq_tie_b", updatedAt: "also-invalid" }),
      makeRaw("doc_seq_tie_a", 5, "invalid", { id: "doc_seq_tie_a", updatedAt: 123 }),
      makeRaw("doc_seq_high", 10, "invalid", { id: "doc_seq_high", pinned: false }),
      makeDocStored("doc_newest", 20, 1, { updatedAt: "2026-12-01T00:00:00.000Z" }),
    ]);

    // 6 unpinned docs, maxWarmDocs = 6 -> no eviction
    expect(await evictColdReplicaDocuments({ replicaStore: replica, maxWarmDocs: 6 })).toEqual({
      evictedDocumentIds: [],
    });

    // Evict oldest 4 unpinned docs in exact tie-break order:
    // syncSeq 2 -> 5 (a before b) -> 10 -> data.updatedAt (2026-01-01) -> newest (2026-12-01)
    const evicted = await evictColdReplicaDocuments({ replicaStore: replica, maxWarmDocs: 2 });
    expect(evicted.evictedDocumentIds).toEqual([
      "doc_null",
      "doc_seq_tie_a",
      "doc_seq_tie_b",
      "doc_seq_high",
    ]);

    // Pinned doc must still exist along with the 2 warmest docs.
    const remainingIds = (await replica.listEntities("document")).map((d) => d.entityId).sort();
    expect(remainingIds).toEqual(["doc_data_date", "doc_newest", "doc_pin"]);
  });
});
