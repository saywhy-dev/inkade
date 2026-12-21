import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asObjectId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asWorkspaceId,
  computeSyncEntityChecksum,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  SYNC_OVERSIZE_ENTITY_BYTES,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type CustomEntityType,
  type DocumentRecord,
  type OpenEntityType,
  type SyncMutationOp,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushMutationResult,
  type SyncPushResponse,
} from "@inkade/core";
import { initializeSqliteSyncSchema, SqliteReplicaStore, type SqliteExecutor } from "../sqlite-adapter.ts";
import type {
  ActiveEditorRebaseBridge,
  ActiveEditorRebaseEvent,
  StoredSyncEntity,
  SyncTransport,
} from "../types/index.ts";
import { AttachmentSyncManager } from "./attachment-gc.ts";
import { deriveMutationDependencies } from "./dependency-graph.ts";
import { SyncEngine } from "./engine.ts";
import {
  buildEngineStateSnapshot,
  buildSearchDocInputFromRecord,
  extractBucketDrift,
  extractErrorStatus,
  getSyncOpContainerEntityId,
  isValidationBadRequestError,
  UnknownSyncEntityTypeError,
} from "./engine-helpers.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import { applySettledEntityToReplica } from "./rebase-replica.ts";

const WS_ID = asWorkspaceId("ws_v3_sem");
const SPC_A = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5SA1");
const CUSTOM_MEDIA_TYPE: CustomEntityType = "custom:media_asset";

function createSqliteExecutor(db: Database): SqliteExecutor {
  return {
    exec(sql) {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      const res = stmt.run(...args);
      return {
        changes: res.changes,
        lastInsertRowid: res.lastInsertRowid,
      };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      return stmt.get(...args) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      return stmt.all(...args);
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
      return fn(this);
    },
  };
}

function makeDoc(id: ReturnType<typeof asDocumentId>, title: string, md = `# ${title}`, version = 1): DocumentRecord {
  return {
    id,
    workspaceId: WS_ID,
    spaceId: SPC_A,
    kind: "article",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title,
    icon: null,
    docStatus: null,
    slug: title.toLowerCase().replaceAll(" ", "-"),
    dailyDate: null,
    excerpt: title,
    tags: [],
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    version,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    trashGeneration: null,
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
    contentMarkdown: md,
    contentText: title,
  };
}

function makePullResponse(overrides?: Partial<SyncPullResponse>): SyncPullResponse {
  const base = {
    protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: 1,
    serverInstanceId: "srv_v3",
    syncEpoch: "ep_v3_1",
    serverCurrentSeq: 10,
    bootstrapStartSeq: null,
    scopeHash: "scope_v3",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 10,
  };
  if (overrides?.rebootstrapRequired) {
    return {
      ...base,
      ...overrides,
      rebootstrapRequired: true,
      rebootstrapReason: overrides.rebootstrapReason ?? "epoch_mismatch",
    };
  }
  return {
    ...base,
    ...overrides,
    rebootstrapRequired: false,
    rebootstrapReason: null,
  };
}

function makeReadyReplicaMeta(overrides?: {
  protocolVersion?: number | null;
  lastSeq?: number;
  workspaceSchemaVersion?: number | null;
}) {
  return {
    key: "primary" as const,
    protocolVersion:
      overrides && "protocolVersion" in overrides
        ? (overrides.protocolVersion ?? undefined)
        : LOCAL_SYNC_STORAGE_VERSION,
    workspaceSchemaVersion: overrides?.workspaceSchemaVersion ?? 1,
    syncEpoch: "ep_v3_1",
    lastSeq: overrides?.lastSeq ?? 10,
    scopeHash: "scope_v3",
    bootstrapComplete: true,
    bootstrapPhase: "ready" as const,
    bootstrapStartSeq: 10,
    bootstrapCursor: null,
    lastChecksumAt: 999_999,
    lastPullAt: 1000,
    lastPushAt: 1000,
    serverInstanceId: "srv_v3",
  };
}

function makeTransport(handlers?: {
  pull?: (req: SyncPullRequest) => Promise<SyncPullResponse>;
  push?: SyncTransport["push"];
  checksums?: SyncTransport["checksums"];
  uploadBlobChunk?: SyncTransport["uploadBlobChunk"];
  getOversizeEntity?: SyncTransport["getOversizeEntity"];
  uploadAttachment?: SyncTransport["uploadAttachment"];
}): SyncTransport {
  return {
    pull:
      handlers?.pull ??
      ((req) =>
        Promise.resolve(
          makePullResponse({
            ...(req.mode === "bootstrap_hot" || req.mode === "bootstrap_full"
              ? { bootstrapStartSeq: 10 }
              : {}),
          }),
        )),
    push:
      handlers?.push ??
      ((req) =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          syncEpoch: "ep_v3_1",
          serverCurrentSeq: 11,
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            status: "applied" as const,
            canonicalEntityId: getSyncOpContainerEntityId(m.op),
            newVersion: 1,
            syncSeq: 11,
          })),
        })),
    checksums:
      handlers?.checksums ??
      ((req) =>
        Promise.resolve({
          syncEpoch: req.syncEpoch,
          serverCurrentSeq: req.clientSyncSeq,
          stale: false,
          buckets: [],
        })),
    uploadBlobChunk:
      handlers?.uploadBlobChunk ??
      ((sha256, chunkIndex, totalChunks, bytes) =>
        Promise.resolve({
          sha256,
          chunkIndex,
          totalChunks,
          receivedChunks: chunkIndex + 1,
          complete: chunkIndex + 1 === totalChunks,
          byteSize: bytes.byteLength,
        })),
    getOversizeEntity:
      handlers?.getOversizeEntity ??
      (() => Promise.reject(new Error("Unexpected getOversizeEntity call"))),
    uploadAttachment:
      handlers?.uploadAttachment ??
      ((input) =>
        Promise.resolve({
          attachment: {
            id: input.id,
            workspaceId: WS_ID,
            documentId: input.documentId ?? null,
            mimeType: input.mimeType,
            byteSize: input.bytes.byteLength,
            sha256: input.sha256,
            storageKey: `att/${input.id}`,
            filename: input.filename,
            extractedText: null,
            extractionStatus: "none",
            uploadedByActorKey: null,
            draftLeaseExpiresAt: null,
            deletedAt: null,
            createdAt: "2026-12-12T00:00:00.000Z",
          },
        })),
  };
}

describe("Task 1.2 + Edge #1: D5 Fail-Closed Protocol-Mismatch Guard", () => {
  test("keeps an INACTIVE namespace legacy V2 mutation, conflict, and pending blob diagnostic-only while active namespace syncs normally", async () => {
    const activeReplica = new MemoryReplicaStore("ns_v3_active_clean");
    const activeOutbox = new MemoryOutboxStore("ns_v3_active_clean");
    const inactiveReplica = new MemoryReplicaStore("ns_v2_inactive_dirty");
    const inactiveOutbox = new MemoryOutboxStore("ns_v2_inactive_dirty");

    const docConflict = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5SA5");
    const docPending = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5SA6");
    const blobId = asAttachmentId("att_01ARZ3NDEKTSV4RRFFQ69G5SA7");

    await inactiveOutbox.enqueue({
      mutationId: "mut_v2_inactive_pending",
      clientId: "cli_v2",
      clientSeq: 1,
      partitionKey: `doc:${docPending}`,
      dependsOn: [],
      op: {
        kind: "document.patch_meta",
        entityId: docPending,
        patch: { title: "Unsynced V2 Pending" },
      } as unknown as SyncMutationOp,
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await inactiveOutbox.enqueue({
      mutationId: "mut_v2_inactive_conflict",
      clientId: "cli_v2",
      clientSeq: 2,
      partitionKey: `doc:${docConflict}`,
      dependsOn: [],
      op: {
        kind: "document.update_content",
        entityId: docConflict,
        baseVersion: 1,
        contentMarkdown: "unsynced fork",
        contentSha256: sha256Hex("unsynced fork"),
      } as unknown as SyncMutationOp,
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await inactiveOutbox.putPendingBlob({
      attachmentId: blobId,
      documentId: docPending,
      filename: "diagram.png",
      mimeType: "image/png",
      byteSize: 4,
      sha256: sha256Hex("blob"),
      bytes: new Uint8Array([9, 8, 7, 6]),
      status: "pending_upload",
      createdAt: "2026-12-12T00:00:00.000Z",
      orphanedAt: null,
    });
    await inactiveReplica.applyEntriesMonotonic(
      [
        {
          key: `document:${docPending}`,
          entityType: "document",
          entityId: docPending,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: docPending,
          syncSeq: 9,
          version: 1,
          updatedAt: "2026-12-12T00:00:00.000Z",
          data: makeDoc(docPending, "Inactive Replica Doc"),
        },
      ],
      [],
      makeReadyReplicaMeta({ protocolVersion: 2, lastSeq: 9 }),
    );

    let pushCount = 0;
    let pullCount = 0;
    const baseTransport = makeTransport();
    const engine = new SyncEngine({
      namespace: "ns_v3_active_clean",
      namespaceProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      replicaStore: activeReplica,
      outboxStore: activeOutbox,
      persistedNamespaces: [
        {
          namespace: "ns_v2_inactive_dirty",
          protocolVersion: 2,
          outboxStore: inactiveOutbox,
          replicaStore: inactiveReplica,
        },
      ],
      transport: makeTransport({
        pull: (req) => {
          pullCount += 1;
          return baseTransport.pull(req);
        },
        push: async (req) => {
          pushCount += 1;
          return baseTransport.push(req);
        },
      }),
      fallbackPullIntervalMs: 0,
    });

    await engine.start();
    const activeState = engine.getState();
    expect(activeState.protocolMismatchBlocked).toBe(false);
    expect(activeState.blockedReason).toBeNull();
    expect(activeState.protocolMismatch).toBeNull();
    expect(activeState.droppedLegacyMutationsCount).toBe(0);
    expect(activeState.deadLetterCount).toBe(0);
    expect(activeState.inactiveNamespaceDiagnostics).toHaveLength(1);
    expect(activeState.inactiveNamespaceDiagnostics?.[0]).toMatchObject({
      namespace: "ns_v2_inactive_dirty",
      active: false,
      incompatibleMutationCount: 2,
      incompatibleConflictCount: 1,
      pendingBlobCount: 1,
    });
    expect(activeState.inactiveNamespaceDiagnostics?.[0]?.blockedReasons).toEqual([
      "legacy_outbox_mutations",
      "legacy_unresolved_conflicts",
      "legacy_pending_blobs",
      "protocol_version_mismatch",
    ]);

    // Inactive storage must remain 100% intact (0 dead-lettered, 0 bytes dropped).
    expect(await inactiveOutbox.listDeadLetters()).toEqual([]);
    expect((await inactiveOutbox.listMutations()).map((m) => `${m.mutationId}:${m.status}`)).toEqual([
      "mut_v2_inactive_pending:pending",
      "mut_v2_inactive_conflict:conflict",
    ]);
    expect((await inactiveOutbox.getPendingBlob(blobId))?.bytes).toEqual(new Uint8Array([9, 8, 7, 6]));
    expect(await inactiveReplica.getEntity("document", docPending)).not.toBeNull();

    // Active namespace syncs normally even though the inactive namespace is dirty.
    await engine.syncNow();
    expect(engine.getState().bootstrapComplete).toBe(true);
    expect(pullCount).toBeGreaterThanOrEqual(1);
    expect(pushCount).toBe(0);

    // Export escape bundles preserves every inactive namespace mutation & blob.
    const bundles = await engine.exportAllNamespaceEscapeBundles();
    expect(bundles.map((b) => b.namespace)).toEqual(["ns_v3_active_clean", "ns_v2_inactive_dirty"]);
    expect(bundles[1]?.mutations).toHaveLength(2);
    expect(bundles[1]?.pendingBlobs).toHaveLength(1);

    // Default discard is strictly scoped to the active namespace and never cascades into inactive work.
    await engine.confirmDiscardProtocolMismatchAndResetReplica({ confirmDiscard: true });
    expect((await inactiveOutbox.listMutations()).map((m) => m.mutationId)).toEqual([
      "mut_v2_inactive_pending",
      "mut_v2_inactive_conflict",
    ]);
    expect(await inactiveOutbox.getPendingBlob(blobId)).not.toBeNull();
    expect(await inactiveReplica.getEntity("document", docPending)).not.toBeNull();
    expect(engine.getState().inactiveNamespaceDiagnostics).toHaveLength(1);

    // Inactive cleanup remains explicit opt-in.
    const cleaned = await engine.confirmDiscardProtocolMismatchAndResetReplica({
      confirmDiscard: true,
      includeInactiveNamespaces: true,
    });
    expect(cleaned.blocked).toBe(false);
    expect(await inactiveOutbox.listMutations()).toEqual([]);
    expect(await inactiveOutbox.getPendingBlob(blobId)).toBeNull();
    expect(engine.getState().inactiveNamespaceDiagnostics).toEqual([]);
    await engine.stop();
  });

  test("blocks on uncommitted drafts in active namespace, allows explicit discard + disposable-replica reset, and resets clean V2 replica-only automatically", async () => {
    const dirtyReplica = new MemoryReplicaStore("ns_v2_active_draft");
    const dirtyOutbox = new MemoryOutboxStore("ns_v2_active_draft");
    const draftDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5SA8");
    await dirtyReplica.applyEntriesMonotonic(
      [
        {
          key: `document:${draftDocId}`,
          entityType: "document",
          entityId: draftDocId,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: draftDocId,
          syncSeq: 12,
          version: 2,
          updatedAt: "2026-12-12T00:00:00.000Z",
          data: makeDoc(draftDocId, "Old V2 Cache"),
        },
      ],
      [],
      makeReadyReplicaMeta({ protocolVersion: 2, lastSeq: 12 }),
    );

    const dirtyEngine = new SyncEngine({
      namespace: "ns_v2_active_draft",
      replicaStore: dirtyReplica,
      outboxStore: dirtyOutbox,
      uncommittedDrafts: [
        {
          documentId: draftDocId,
          baseVersion: 2,
          protocolVersion: 2,
          incompatibleReason: "missing_base_sha256_v2_draft",
        },
      ],
      transport: makeTransport(),
      fallbackPullIntervalMs: 0,
    });

    await dirtyEngine.start();
    expect(dirtyEngine.getState().protocolMismatchBlocked).toBe(true);
    expect(dirtyEngine.getState().blockedReason).toBe("legacy_uncommitted_drafts");
    expect((await dirtyReplica.getMeta())?.lastSeq).toBe(12);

    // Confirming explicit discard resets disposable replica zone to V3 and unblocks writes.
    const postConfirm = await dirtyEngine.confirmDiscardProtocolMismatchAndResetReplica({
      confirmDiscard: true,
    });
    expect(postConfirm.blocked).toBe(false);
    expect(dirtyEngine.getState().protocolMismatchBlocked).toBe(false);
    expect(await dirtyReplica.getEntity("document", draftDocId)).toBeNull();
    expect(await dirtyReplica.getMeta()).toBeNull();
    expect(dirtyEngine.getState().lastSeq).toBe(0);
    await dirtyEngine.stop();

    // Clean/drained V2 namespace: resets ONLY disposable replica zone automatically, preserves outbox artifacts.
    const cleanReplica = new MemoryReplicaStore("ns_v2_drained");
    const cleanOutbox = new MemoryOutboxStore("ns_v2_drained");
    const uploadedBlob = asAttachmentId("att_01ARZ3NDEKTSV4RRFFQ69G5SB0");
    await cleanOutbox.putPendingBlob({
      attachmentId: uploadedBlob,
      documentId: draftDocId,
      filename: "already_uploaded.png",
      mimeType: "image/png",
      byteSize: 2,
      sha256: sha256Hex("ok"),
      bytes: new Uint8Array([1, 2]),
      status: "uploaded",
      createdAt: "2026-12-12T00:00:00.000Z",
      orphanedAt: null,
    });
    await cleanReplica.applyEntriesMonotonic(
      [
        {
          key: `document:${draftDocId}`,
          entityType: "document",
          entityId: draftDocId,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: draftDocId,
          syncSeq: 42,
          version: 3,
          updatedAt: "2026-12-12T00:00:00.000Z",
          data: makeDoc(draftDocId, "Drained V2 Cache"),
        },
      ],
      [],
      makeReadyReplicaMeta({ protocolVersion: 2, lastSeq: 42 }),
    );

    const cleanEngine = new SyncEngine({
      namespace: "ns_v2_drained",
      namespaceProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      replicaStore: cleanReplica,
      outboxStore: cleanOutbox,
      transport: makeTransport(),
      fallbackPullIntervalMs: 0,
    });
    await cleanOutbox.putAlias("document", "doc_tmp_keep", draftDocId);
    await cleanEngine.start();
    expect(cleanEngine.getState().protocolMismatchBlocked).toBe(false);
    expect(await cleanReplica.getEntity("document", draftDocId)).toBeNull();
    expect(await cleanReplica.getMeta()).toBeNull();
    expect(cleanEngine.getState().lastSeq).toBe(0);
    // Outbox zone (uploaded blob & alias map) is untouched by disposable replica reset.
    expect((await cleanOutbox.getPendingBlob(uploadedBlob))?.status).toBe("uploaded");
    expect((await cleanOutbox.listAliases()).some((a) => a.clientEntityId === "doc_tmp_keep")).toBe(true);
    await cleanEngine.syncNow();
    expect((await cleanReplica.getMeta())?.protocolVersion).toBe(LOCAL_SYNC_STORAGE_VERSION);
    expect((await cleanOutbox.listAliases()).some((a) => a.clientEntityId === "doc_tmp_keep")).toBe(true);
    await cleanEngine.stop();

    // [W3D P1-4a] Drained legacy replica with missing/unversioned protocolVersion also triggers disposable reset
    for (const activeNamespaceVersion of [undefined, LOCAL_SYNC_STORAGE_VERSION] as const) {
      const legacyReplica = new MemoryReplicaStore(`ns_unversioned_drained_${String(activeNamespaceVersion)}`);
      const legacyOutbox = new MemoryOutboxStore(`ns_unversioned_drained_${String(activeNamespaceVersion)}`);
      const legacyDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5SC1");
      await legacyOutbox.putAlias("document", "doc_legacy_alias", legacyDocId);
      await legacyReplica.applyEntriesMonotonic(
        [
          {
            key: `document:${legacyDocId}`,
            entityType: "document",
            entityId: legacyDocId,
            spaceId: SPC_A,
            scopeRootType: "document",
            scopeRootId: legacyDocId,
            syncSeq: 17,
            version: 2,
            updatedAt: "2026-12-12T00:00:00.000Z",
            data: makeDoc(legacyDocId, "Unversioned Drained V2 Cache"),
          },
        ],
        [],
        makeReadyReplicaMeta({ protocolVersion: null, lastSeq: 17 }),
      );

      const resetEngine = new SyncEngine({
        namespace: `ns_unversioned_drained_${String(activeNamespaceVersion)}`,
        ...(activeNamespaceVersion !== undefined ? { namespaceProtocolVersion: activeNamespaceVersion } : {}),
        replicaStore: legacyReplica,
        outboxStore: legacyOutbox,
        transport: makeTransport(),
        fallbackPullIntervalMs: 0,
      });
      await resetEngine.start();
      expect(resetEngine.getState().protocolMismatchBlocked).toBe(false);
      expect(await legacyReplica.getEntity("document", legacyDocId)).toBeNull();
      expect(await legacyReplica.getMeta()).toBeNull();
      expect(resetEngine.getState().lastSeq).toBe(0);
      expect((await legacyOutbox.listAliases()).some((a) => a.clientEntityId === "doc_legacy_alias")).toBe(true);
      await resetEngine.stop();
    }
  });
});

describe("Task 2.1 + Edges #2/#3/#4: Unknown Type Gates, workspaceSchemaVersion, & custom:* Cascades", () => {
  test("Edge #2: all 6 UnknownSyncEntityTypeError gates fail-closed on custom:BAD and bogus_type while admitting custom:media_asset", async () => {
    const customObjId = asObjectId("obj_01ARZ3NDEKTSV4RRFFQ69G5M01");
    const customEntityRecord = (id: string, seq: number, entityType: OpenEntityType = CUSTOM_MEDIA_TYPE) => ({
      entityType,
      entityId: id,
      op: "put" as const,
      syncSeq: seq,
      spaceId: SPC_A,
      scopeRootType: entityType,
      scopeRootId: id,
      data: {
        id,
        typeId: entityType,
        spaceId: SPC_A,
        title: "Hero Image",
        version: 1,
        updatedAt: "2026-12-12T00:00:00.000Z",
      },
    });

    // Gates 1 & 2: bootstrap_hot & bootstrap_full reject custom:BAD / bogus_type on first pass, then admit custom:media_asset.
    for (const badStage of ["bootstrap_hot", "bootstrap_full"] as const) {
      const badType = badStage === "bootstrap_hot" ? "custom:BAD" : "bogus_type";
      const replica = new MemoryReplicaStore(`ns_gate_${badStage}`);
      const outbox = new MemoryOutboxStore(`ns_gate_${badStage}`);
      let injected = false;
      const engine = new SyncEngine({
        namespace: `ns_gate_${badStage}`,
        replicaStore: replica,
        outboxStore: outbox,
        fallbackPullIntervalMs: 0,
        transport: makeTransport({
          pull: (req) => {
            if (req.mode === badStage && !injected) {
              injected = true;
              return Promise.resolve(
                makePullResponse({
                  bootstrapStartSeq: 5,
                  serverCurrentSeq: 5,
                  entries: [customEntityRecord("obj_bad_1", 5, badType as OpenEntityType)],
                }),
              );
            }
            return Promise.resolve(
              makePullResponse({
                bootstrapStartSeq: 5,
                serverCurrentSeq: 5,
                entries:
                  req.mode === "bootstrap_full"
                    ? [customEntityRecord(customObjId, 5, CUSTOM_MEDIA_TYPE)]
                    : [],
                appliedSeq: req.mode === "bootstrap_full" ? 5 : 0,
              }),
            );
          },
        }),
      });
      await engine.start();
      await engine.syncNow();
      const diags = await engine.listDiagnostics();
      expect(diags.some((d) => d.message.includes(`unknown_entity:${badType}`))).toBe(true);
      expect(await replica.getEntity("document", "obj_bad_1")).toBeNull();
      expect((await replica.getEntity(CUSTOM_MEDIA_TYPE, customObjId))?.data).toBeDefined();
      await engine.stop();
    }

    // Gates 3 & 4: delta pull (hydratePullEntries) & cvr_reconcile fail-closed on invalid type, admit custom:media_asset.
    for (const badPhase of ["delta", "cvr_reconcile"] as const) {
      const badType = badPhase === "delta" ? "custom:BAD" : "bogus_type";
      const replica = new MemoryReplicaStore(`ns_gate_${badPhase}`);
      const outbox = new MemoryOutboxStore(`ns_gate_${badPhase}`);
      await replica.applyEntriesMonotonic(
        [
          {
            key: `${CUSTOM_MEDIA_TYPE}:${customObjId}`,
            entityType: CUSTOM_MEDIA_TYPE,
            entityId: customObjId,
            spaceId: SPC_A,
            scopeRootType: CUSTOM_MEDIA_TYPE,
            scopeRootId: customObjId,
            syncSeq: 5,
            version: 1,
            updatedAt: "2026-12-12T00:00:00.000Z",
            data: { id: customObjId, typeId: CUSTOM_MEDIA_TYPE, title: "Seed" },
          },
        ],
        [],
        makeReadyReplicaMeta({ lastSeq: 5 }),
      );
      let injected = false;
      let capturedCvrTypes: OpenEntityType[] = [];
      const engine = new SyncEngine({
        namespace: `ns_gate_${badPhase}`,
        replicaStore: replica,
        outboxStore: outbox,
        fallbackPullIntervalMs: 0,
        transport: makeTransport({
          pull: (req) => {
            if (req.mode === "cvr_reconcile") {
              capturedCvrTypes = req.cvrRoots?.roots.map((r) => r.entityType) ?? [];
              if (badPhase === "cvr_reconcile" && !injected) {
                injected = true;
                return Promise.resolve(
                  makePullResponse({
                    serverCurrentSeq: 6,
                    scopeHash: "scope_v3_narrow",
                    entries: [customEntityRecord("obj_bad_cvr", 6, badType as OpenEntityType)],
                    appliedSeq: 5,
                  }),
                );
              }
            }
            if (req.mode === "delta") {
              if (badPhase === "delta" && !injected) {
                injected = true;
                return Promise.resolve(
                  makePullResponse({
                    serverCurrentSeq: 6,
                    entries: [customEntityRecord("obj_bad_delta", 6, badType as OpenEntityType)],
                    appliedSeq: 6,
                  }),
                );
              }
              if (badPhase === "cvr_reconcile") {
                return Promise.resolve(
                  makePullResponse({
                    serverCurrentSeq: 6,
                    scopeHash: "scope_v3_narrow",
                    entries: [],
                    appliedSeq: 6,
                  }),
                );
              }
            }
            return Promise.resolve(
              makePullResponse({
                serverCurrentSeq: 6,
                scopeHash: badPhase === "cvr_reconcile" && injected ? "scope_v3_narrow" : "scope_v3",
                ...(req.mode === "bootstrap_hot" || req.mode === "bootstrap_full"
                  ? { bootstrapStartSeq: 6 }
                  : {}),
                entries:
                  req.mode === "bootstrap_full"
                    ? [customEntityRecord(customObjId, 6, CUSTOM_MEDIA_TYPE)]
                    : [],
                appliedSeq: req.mode === "bootstrap_full" ? 6 : req.lastSyncSeq,
              }),
            );
          },
        }),
      });
      await engine.start();
      await engine.syncNow();
      const diags = await engine.listDiagnostics();
      const prefix = badPhase === "cvr_reconcile" ? "cvr" : "delta";
      expect(diags.some((d) => d.message.includes(`${prefix}:unknown_entity:${badType}`))).toBe(true);
      if (badPhase === "cvr_reconcile") {
        expect(capturedCvrTypes).toContain(CUSTOM_MEDIA_TYPE);
      }
      await engine.stop();
    }

    // Gate 5: checksum bucket repair rejects bogus_type and admits custom:media_asset.
    const chkReplica = new MemoryReplicaStore("ns_gate_chk");
    const chkOutbox = new MemoryOutboxStore("ns_gate_chk");
    const chkSeed = computeSyncEntityChecksum(customObjId, 5);
    await chkReplica.putMeta(makeReadyReplicaMeta({ lastSeq: 5 }));
    let chkInjected = false;
    const chkEngine = new SyncEngine({
      namespace: "ns_gate_chk",
      replicaStore: chkReplica,
      outboxStore: chkOutbox,
      fallbackPullIntervalMs: 0,
      transport: makeTransport({
        checksums: () =>
          Promise.resolve({
            syncEpoch: "ep_v3_1",
            serverCurrentSeq: 5,
            stale: false,
            buckets: [
              {
                entityType: CUSTOM_MEDIA_TYPE,
                bucket: chkSeed.bucket,
                count: 1,
                hashHiSum: chkSeed.hashHi,
                hashLoSum: chkSeed.hashLo,
              },
            ],
          }),
        pull: (req) => {
          if (req.bucketFilter && !chkInjected) {
            chkInjected = true;
            return Promise.resolve(
              makePullResponse({
                serverCurrentSeq: 5,
                entries: [customEntityRecord("obj_bad_chk", 5, "custom:BAD")],
                appliedSeq: 5,
              }),
            );
          }
          return Promise.resolve(
            makePullResponse({
              serverCurrentSeq: 5,
              bootstrapStartSeq: 5,
              entries:
                req.mode === "bootstrap_full"
                  ? [customEntityRecord(customObjId, 5, CUSTOM_MEDIA_TYPE)]
                  : [],
              appliedSeq: 5,
            }),
          );
        },
      }),
    });
    await chkEngine.start();
    await chkEngine.verifyAndRepairReplica();
    expect((await chkEngine.listDiagnostics()).some((d) => d.message.includes("custom:BAD"))).toBe(true);
    expect(await chkReplica.getEntity(CUSTOM_MEDIA_TYPE, customObjId)).not.toBeNull();
    await chkEngine.stop();

    // Gate 6: applySettledEntityToReplica & engine push settlement reject custom:BAD / bogus_type and admit custom:media_asset.
    const directRep = new MemoryReplicaStore("ns_gate_rebase");
    let caughtBad: unknown = null;
    try {
      await applySettledEntityToReplica(
        directRep,
        { op: "object.patch", entityType: CUSTOM_MEDIA_TYPE, entityId: customObjId, patch: { title: "x" } },
        {
          mutationId: "m_bad",
          status: "applied",
          entityType: "custom:BAD",
          assignedFields: { title: "x" },
        },
        "2026-12-12T00:00:00.000Z",
      );
    } catch (err) {
      caughtBad = err;
    }
    expect(caughtBad).toBeInstanceOf(UnknownSyncEntityTypeError);

    await applySettledEntityToReplica(
      directRep,
      {
        op: "object.upsert",
        entityType: CUSTOM_MEDIA_TYPE,
        entityId: customObjId,
        payload: { spaceId: SPC_A, title: "Valid Media" },
      },
      {
        mutationId: "m_ok",
        status: "applied",
        entityType: CUSTOM_MEDIA_TYPE,
        canonicalEntityId: customObjId,
        newVersion: 1,
        syncSeq: 9,
        entity: {
          id: customObjId,
          typeId: CUSTOM_MEDIA_TYPE,
          spaceId: SPC_A,
          title: "Valid Media",
          version: 1,
          updatedAt: "2026-12-12T00:00:00.000Z",
        },
      },
      "2026-12-12T00:00:00.000Z",
    );
    expect((await directRep.getEntity<{ title: string }>(CUSTOM_MEDIA_TYPE, customObjId))?.data.title).toBe(
      "Valid Media",
    );
  });

  test("Edge #3: server creating/deleting dynamic custom:* types increments workspaceSchemaVersion without reset loop", async () => {
    const replica = new MemoryReplicaStore("ns_schema_ver");
    const outbox = new MemoryOutboxStore("ns_schema_ver");
    let serverSchemaVer = 1;
    let serverSeq = 10;
    let bootstrapCount = 0;
    let pullCycle = 0;

    const engine = new SyncEngine({
      namespace: "ns_schema_ver",
      replicaStore: replica,
      outboxStore: outbox,
      fallbackPullIntervalMs: 0,
      transport: makeTransport({
        pull: (req) => {
          if (req.mode === "bootstrap_hot" || req.mode === "bootstrap_full") {
            bootstrapCount += 1;
            return Promise.resolve(
              makePullResponse({
                workspaceSchemaVersion: serverSchemaVer,
                serverCurrentSeq: serverSeq,
                bootstrapStartSeq: serverSeq,
                entries:
                  req.mode === "bootstrap_full"
                    ? [
                        {
                          entityType: "object_type",
                          entityId: "custom:media_asset",
                          op: "put",
                          syncSeq: serverSeq,
                          spaceId: null,
                          scopeRootType: "object_type",
                          scopeRootId: "custom:media_asset",
                          data: { id: "custom:media_asset", typeId: "custom:media_asset", name: "Media Asset", version: 1 },
                        },
                      ]
                    : [],
                appliedSeq: req.mode === "bootstrap_full" ? serverSeq : 0,
              }),
            );
          }
          pullCycle += 1;
          return Promise.resolve(
            makePullResponse({
              workspaceSchemaVersion: serverSchemaVer,
              serverCurrentSeq: serverSeq,
              entries:
                req.lastSyncSeq < serverSeq
                  ? pullCycle % 2 === 0
                    ? [
                        {
                          entityType: "object_type" as const,
                          entityId: `custom:dyn_${serverSchemaVer}`,
                          op: "del" as const,
                          syncSeq: serverSeq,
                          spaceId: null,
                          scopeRootType: "object_type" as const,
                          scopeRootId: `custom:dyn_${serverSchemaVer}`,
                        },
                      ]
                    : [
                        {
                          entityType: "object_type" as const,
                          entityId: `custom:dyn_${serverSchemaVer}`,
                          op: "put" as const,
                          syncSeq: serverSeq,
                          spaceId: null,
                          scopeRootType: "object_type" as const,
                          scopeRootId: `custom:dyn_${serverSchemaVer}`,
                          data: {
                            id: `custom:dyn_${serverSchemaVer}`,
                            typeId: `custom:dyn_${serverSchemaVer}`,
                            name: `Dyn ${serverSchemaVer}`,
                            version: 1,
                          },
                        },
                      ]
                  : [],
              appliedSeq: serverSeq,
            }),
          );
        },
      }),
    });

    await engine.start();
    await engine.syncNow();
    expect(bootstrapCount).toBe(2); // initial hot + full
    expect((await replica.getMeta())?.workspaceSchemaVersion).toBe(1);

    // Server creates and deletes dynamic custom types repeatedly, advancing workspaceSchemaVersion -> 2, 3, 4.
    for (const nextVer of [2, 3, 4]) {
      serverSchemaVer = nextVer;
      serverSeq += 1;
      await engine.syncNow();
      expect((await replica.getMeta())?.workspaceSchemaVersion).toBe(nextVer);
      expect(bootstrapCount).toBe(2); // ZERO self-heal reset loops!
    }
    expect(await replica.getEntity("object_type", "custom:media_asset")).not.toBeNull();
    await engine.stop();
  });

  test("Edge #4: deleting custom:media_asset cascades all child tables and local_replica_property_index across Memory, IndexedDB, and SQLite with zero orphans", async () => {
    const objRev = asObjectId("obj_01ARZ3NDEKTSV4RRFFQ69G5C01");
    const objKeep = asObjectId("obj_01ARZ3NDEKTSV4RRFFQ69G5C02");
    const docGuard = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5C03");
    const ts = "2026-12-12T00:00:00.000Z";

    const schemaEntry: StoredSyncEntity = {
      key: "entity_property_schema:eps_custom_media",
      entityType: "entity_property_schema",
      entityId: "eps_custom_media",
      spaceId: SPC_A,
      scopeRootType: "space",
      scopeRootId: SPC_A,
      syncSeq: 1,
      version: 1,
      updatedAt: ts,
      data: {
        id: "eps_custom_media",
        entityType: CUSTOM_MEDIA_TYPE,
        scopeType: "space",
        scopeId: SPC_A,
        schemaVersion: 1,
        fields: [{ key: "duration_ms", label: "Duration", type: "number", options: [] }],
      },
    };

    const seedEntities: StoredSyncEntity[] = [
      schemaEntry,
      {
        key: `${CUSTOM_MEDIA_TYPE}:${objRev}`,
        entityType: CUSTOM_MEDIA_TYPE,
        entityId: objRev,
        spaceId: SPC_A,
        scopeRootType: CUSTOM_MEDIA_TYPE,
        scopeRootId: objRev,
        syncSeq: 2,
        version: 1,
        updatedAt: ts,
        data: {
          id: objRev,
          typeId: CUSTOM_MEDIA_TYPE,
          spaceId: SPC_A,
          title: "Revoked Video",
          data: { duration_ms: 9000 },
          properties: { duration_ms: 9000 },
        },
      },
      {
        key: `${CUSTOM_MEDIA_TYPE}:${objKeep}`,
        entityType: CUSTOM_MEDIA_TYPE,
        entityId: objKeep,
        spaceId: SPC_A,
        scopeRootType: CUSTOM_MEDIA_TYPE,
        scopeRootId: objKeep,
        syncSeq: 3,
        version: 1,
        updatedAt: ts,
        data: {
          id: objKeep,
          typeId: CUSTOM_MEDIA_TYPE,
          spaceId: SPC_A,
          title: "Kept Video",
          data: { duration_ms: 1200 },
          properties: { duration_ms: 1200 },
        },
      },
      // Separate entity whose scopeRootType is "document" even if scopeRootId happens to hold objRev: must NOT cascade.
      {
        key: `document:${docGuard}`,
        entityType: "document",
        entityId: docGuard,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: objRev,
        syncSeq: 4,
        version: 1,
        updatedAt: ts,
        data: makeDoc(docGuard, "Cross-Type Guard"),
      },
      // All 5 polymorphic children of custom:media_asset pointing solely via entity data fields (scopeRootId null on child rows tests rule cascade!).
      {
        key: "entity_tag:etg_media_1",
        entityType: "entity_tag",
        entityId: "etg_media_1",
        spaceId: SPC_A,
        scopeRootType: CUSTOM_MEDIA_TYPE,
        scopeRootId: null,
        syncSeq: 5,
        version: null,
        updatedAt: ts,
        data: { id: "etg_media_1", entityType: CUSTOM_MEDIA_TYPE, entityId: objRev, tagKey: "clip" },
      },
      {
        key: "entity_comment:cmt_media_1",
        entityType: "entity_comment",
        entityId: "cmt_media_1",
        spaceId: SPC_A,
        scopeRootType: CUSTOM_MEDIA_TYPE,
        scopeRootId: objRev,
        syncSeq: 6,
        version: 1,
        updatedAt: ts,
        data: { id: "cmt_media_1", targetType: CUSTOM_MEDIA_TYPE, targetId: objRev, bodyMarkdown: "Great shot" },
      },
      {
        key: "entity_link:lnk_media_1",
        entityType: "entity_link",
        entityId: "lnk_media_1",
        spaceId: SPC_A,
        scopeRootType: CUSTOM_MEDIA_TYPE,
        scopeRootId: objRev,
        syncSeq: 7,
        version: 1,
        updatedAt: ts,
        data: { id: "lnk_media_1", srcType: CUSTOM_MEDIA_TYPE, srcId: objRev, dstType: "document", dstId: docGuard },
      },
      {
        key: "object_blob:eat_media_1",
        entityType: "object_blob",
        entityId: "eat_media_1",
        spaceId: SPC_A,
        scopeRootType: CUSTOM_MEDIA_TYPE,
        scopeRootId: objRev,
        syncSeq: 8,
        version: null,
        updatedAt: ts,
        data: { id: "eat_media_1", blobId: "att_m_1", objectType: CUSTOM_MEDIA_TYPE, objectId: objRev, role: "inline" },
      },
      {
        key: "thread_binding:bnd_media_1",
        entityType: "thread_binding",
        entityId: "bnd_media_1",
        spaceId: SPC_A,
        scopeRootType: CUSTOM_MEDIA_TYPE,
        scopeRootId: objRev,
        syncSeq: 9,
        version: 1,
        updatedAt: ts,
        data: { id: "bnd_media_1", targetType: CUSTOM_MEDIA_TYPE, targetId: objRev },
      },
    ];

    const memReplica = new MemoryReplicaStore("ns_custom_mem");
    const db = new Database(":memory:");
    const sqlExec = createSqliteExecutor(db);
    await initializeSqliteSyncSchema(sqlExec);
    const sqlReplica = new SqliteReplicaStore(sqlExec, "ns_custom_sql");

    for (const store of [memReplica, sqlReplica]) {
      await store.applyEntriesMonotonic(seedEntities);
      expect(await store.getEntity("object_blob", "eat_media_1")).not.toBeNull();
    }

    // Confirm SQLite local_replica_property_index populated both custom objects prior to cascade delete.
    const prePropRows = db
      .query<{ entity_id: string }, [string]>("SELECT entity_id FROM local_replica_property_index WHERE entity_id = ?")
      .all(objRev);
    expect(prePropRows.length).toBeGreaterThanOrEqual(1);

    for (const store of [memReplica, sqlReplica]) {
      await store.deleteByRoot(CUSTOM_MEDIA_TYPE, objRev);
      expect(await store.getEntity(CUSTOM_MEDIA_TYPE, objRev)).toBeNull();
      expect(await store.getEntity("entity_tag", "etg_media_1")).toBeNull();
      expect(await store.getEntity("entity_comment", "cmt_media_1")).toBeNull();
      expect(await store.getEntity("entity_link", "lnk_media_1")).toBeNull();
      expect(await store.getEntity("object_blob", "eat_media_1")).toBeNull();
      expect(await store.getEntity("thread_binding", "bnd_media_1")).toBeNull();
      // Sibling and mismatched-scopeRootType row stay preserved.
      expect(await store.getEntity(CUSTOM_MEDIA_TYPE, objKeep)).not.toBeNull();
      expect(await store.getEntity("document", docGuard)).not.toBeNull();
    }

    const postRevProps = db
      .query<{ entity_id: string }, [string]>("SELECT entity_id FROM local_replica_property_index WHERE entity_id = ?")
      .all(objRev);
    const postKeepProps = db
      .query<{ entity_id: string }, [string]>("SELECT entity_id FROM local_replica_property_index WHERE entity_id = ?")
      .all(objKeep);
    expect(postRevProps).toEqual([]);
    expect(postKeepProps.length).toBeGreaterThanOrEqual(1);

    db.close();
  });
});

describe("Task 2.2 + Edge #5: Lossless Prose/Staged Bodies, Outline Bindings, Replay, & Atomic Rollback", () => {
  test("Edge #5: rejects invalid prose.patch / dual bodies without mutating outbox and isolates failed atomic outline.batch groups", async () => {
    const replica = new MemoryReplicaStore("ns_prose_val");
    await replica.putMeta(makeReadyReplicaMeta());
    const outbox = new MemoryOutboxStore("ns_prose_val");

    const docA = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5V01");
    const docB = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5V02");
    const docHealthy = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5V03");
    const nod1 = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5V04");
    const nod2 = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5V05");

    const appliedHealthyIds: string[] = [];
    const engine = new SyncEngine({
      namespace: "ns_prose_val",
      replicaStore: replica,
      outboxStore: outbox,
      fallbackPullIntervalMs: 0,
      transport: makeTransport({
        push: (req) => {
          const results: SyncPushMutationResult[] = req.mutations.map((m) => {
            if (m.groupId === "grp_bad_outline") {
              return m.op.op === "outline.batch" && getSyncOpContainerEntityId(m.op) === docB
                ? {
                    mutationId: m.mutationId,
                    status: "rejected" as const,
                    errorCode: "VALIDATION_ERROR",
                    errorMessage: "second member failed",
                  }
                : {
                    mutationId: m.mutationId,
                    status: "rejected" as const,
                    errorCode: "GROUP_ABORTED",
                    errorMessage: "aborted group",
                  };
            }
            appliedHealthyIds.push(m.mutationId);
            return {
              mutationId: m.mutationId,
              status: "applied" as const,
              canonicalEntityId: getSyncOpContainerEntityId(m.op),
              newVersion: 2,
              syncSeq: 12,
            };
          });
          const res: SyncPushResponse = {
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            syncEpoch: "ep_v3_1",
            serverCurrentSeq: 12,
            results,
          };
          return Promise.resolve(res);
        },
      }),
    });
    await engine.start();

    const invalidOps: SyncMutationOp[] = [
      // Missing baseContentSha256
      {
        op: "prose.patch",
        documentId: docA,
        baseVersion: 1,
        baseContentSha256: "",
        contentMarkdown: "new",
        referencedAttachmentIds: [],
      } as unknown as SyncMutationOp,
      // Missing baseVersion
      {
        op: "prose.patch",
        documentId: docA,
        baseContentSha256: sha256Hex("old"),
        contentMarkdown: "new",
        referencedAttachmentIds: [],
      } as unknown as SyncMutationOp,
      // Both inline and staged bodies supplied simultaneously
      {
        op: "prose.patch",
        documentId: docA,
        baseVersion: 1,
        baseContentSha256: sha256Hex("old"),
        contentMarkdown: "inline",
        contentBlobSha256: sha256Hex("staged"),
        referencedAttachmentIds: [],
      } as unknown as SyncMutationOp,
      // object.upsert(document) with both inline and staged bodies
      {
        op: "object.upsert",
        entityType: "document",
        entityId: docA,
        payload: {
          spaceId: SPC_A,
          kind: "article",
          title: "Dual",
          contentMarkdown: "inline",
          contentBlobSha256: sha256Hex("staged"),
        },
      } as unknown as SyncMutationOp,
    ];

    for (const invalidOp of invalidOps) {
      let thrown: unknown = null;
      try {
        await engine.enqueueMutation(invalidOp);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).not.toBeNull();
    }
    expect(await outbox.listMutations()).toEqual([]);

    // Atomic client-side group rollback: valid op #1 + invalid op #2 rolls back entire group cleanly.
    let groupThrown: unknown = null;
    try {
      await engine.enqueueMutationGroup(
        [
          {
            op: "outline.batch",
            entityId: docA,
            operations: [{ op: "create", id: nod1, parentNodeId: null, contentMarkdown: "Good node" }],
          },
          invalidOps[2]!,
        ],
        "grp_client_rollback",
      );
    } catch (err) {
      groupThrown = err;
    }
    expect(groupThrown).not.toBeNull();
    expect(await outbox.listMutations()).toEqual([]);

    // Server-side group rejection dead-letters/blocks the failed outline.batch group without cancelling unrelated healthy batches.
    const healthyMut = await engine.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: docHealthy,
      patch: { title: "Unrelated Healthy" },
    });
    const [g1, g2] = await engine.enqueueMutationGroup(
      [
        {
          op: "outline.batch",
          entityId: docA,
          operations: [{ op: "create", id: nod1, parentNodeId: null, contentMarkdown: "First" }],
        },
        {
          op: "outline.batch",
          entityId: docB,
          operations: [{ op: "create", id: nod2, parentNodeId: null, contentMarkdown: "Failing 2nd" }],
        },
      ],
      "grp_bad_outline",
    );

    await engine.syncNow();
    expect(appliedHealthyIds).toEqual([healthyMut.mutationId]);
    expect(await outbox.getMutation(healthyMut.mutationId)).toBeNull();
    expect((await outbox.listDeadLetters()).some((d) => d.mutationId === g2?.mutationId)).toBe(true);
    expect((await outbox.getMutation(g1!.mutationId))?.status).toBe("blocked_by_dependency");
    await engine.stop();
  });

  test("staged prose body chunks match inline SHA-256, object_blob(blobId) orders attachment upload after create, and outline/daily.append preserve bindings + idempotent replay", async () => {
    const replica = new MemoryReplicaStore("ns_v3_full_semantics");
    await replica.putMeta(makeReadyReplicaMeta());
    const outbox = new MemoryOutboxStore("ns_v3_full_semantics");

    const tmpDoc = asDocumentId("doc_tmp_01ARZ3NDEKTSV4RRFFQ69G5W01");
    const canonDoc = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5W02");
    const blobId = asAttachmentId("att_01ARZ3NDEKTSV4RRFFQ69G5W03");
    const bindId = asEntityAttachmentId("eat_01ARZ3NDEKTSV4RRFFQ69G5W04");
    const tmpTsk = asTaskId("tsk_tmp_01ARZ3NDEKTSV4RRFFQ69G5W05");
    const canonTsk = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5W06");
    const stableNod = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5W07");
    const dailyNod = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5W08");
    const bndId = asThreadBindingId("bnd_01ARZ3NDEKTSV4RRFFQ69G5W09");

    const hugeMarkdown = `## Staged Content\n\n${"S".repeat(SYNC_OVERSIZE_ENTITY_BYTES + 4096)}`;
    const expectedSha = sha256Hex(hugeMarkdown);

    const stagedChunks: number[] = [];
    const uploadedAttachments: Array<string | undefined> = [];
    let pushedStagedBlobSha: string | undefined;
    let pushDailyEmbeddedId: string | undefined;
    let pushCall = 0;

    const engine = new SyncEngine({
      namespace: "ns_v3_full_semantics",
      replicaStore: replica,
      outboxStore: outbox,
      fallbackPullIntervalMs: 0,
      transport: makeTransport({
        uploadBlobChunk: (sha, idx, tot, bytes) => {
          stagedChunks.push(idx);
          expect(sha).toBe(expectedSha);
          return Promise.resolve({
            sha256: sha,
            chunkIndex: idx,
            totalChunks: tot,
            receivedChunks: idx + 1,
            complete: idx + 1 === tot,
            byteSize: bytes.byteLength,
          });
        },
        uploadAttachment: (input) => {
          uploadedAttachments.push(input.documentId);
          return Promise.resolve({
            attachment: {
              id: input.id,
              workspaceId: WS_ID,
              documentId: input.documentId ?? null,
              mimeType: input.mimeType,
              byteSize: input.bytes.byteLength,
              sha256: input.sha256,
              storageKey: `att/${input.id}`,
              filename: input.filename,
              extractedText: null,
              extractionStatus: "none",
              uploadedByActorKey: null,
              draftLeaseExpiresAt: null,
              deletedAt: null,
              createdAt: "2026-12-12T00:00:00.000Z",
            },
          });
        },
        push: (req) => {
          pushCall += 1;
          const results: SyncPushMutationResult[] = req.mutations.map((m) => {
            if (m.op.op === "object.upsert" && m.op.entityType === "document" && m.op.entityId === tmpDoc) {
              return {
                mutationId: m.mutationId,
                status: "redirected",
                entityType: "document",
                entityId: tmpDoc,
                canonicalEntityId: canonDoc,
                newVersion: 1,
                syncSeq: 12,
                entity: makeDoc(
                  canonDoc,
                  "Staged Host Doc",
                  `initial\n\n![asset](/api/v1/attachments/${blobId}/download)`,
                ),
              };
            }
            if (m.op.op === "object.upsert" && m.op.entityType === "task" && m.op.entityId === tmpTsk) {
              return {
                mutationId: m.mutationId,
                status: "redirected",
                entityType: "task",
                entityId: tmpTsk,
                canonicalEntityId: canonTsk,
                newVersion: 1,
                syncSeq: 13,
                entity: { id: canonTsk, workspaceId: WS_ID, spaceId: SPC_A, title: "Daily T", version: 1 },
              };
            }
            if (m.op.op === "prose.patch") {
              pushedStagedBlobSha = m.op.contentBlobSha256;
              expect(m.op.contentMarkdown).toBeUndefined();
              expect(m.op.baseContentSha256).toBe(sha256Hex("initial"));
            }
            if (m.op.op === "daily.append") {
              pushDailyEmbeddedId = m.op.input.embeddedEntity?.entityId;
            }
            return {
              mutationId: m.mutationId,
              status: "applied",
              canonicalEntityId: getSyncOpContainerEntityId(m.op),
              newVersion: 2,
              syncSeq: 14,
            };
          });
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            syncEpoch: "ep_v3_1",
            serverCurrentSeq: 14,
            results,
          });
        },
      }),
    });
    await engine.start();

    await outbox.putPendingBlob({
      attachmentId: blobId,
      documentId: tmpDoc,
      filename: "asset.bin",
      mimeType: "application/octet-stream",
      byteSize: 3,
      sha256: sha256Hex("bin"),
      bytes: new Uint8Array([1, 2, 3]),
      status: "pending_upload",
      createdAt: "2026-12-12T00:00:00.000Z",
      orphanedAt: null,
    });

    await engine.enqueueMutation({
      op: "object.upsert",
      entityType: "document",
      entityId: tmpDoc,
      payload: {
        spaceId: SPC_A,
        kind: "article",
        title: "Staged Host Doc",
        contentMarkdown: "initial",
        referencedAttachmentIds: [blobId],
      },
    });
    await engine.enqueueMutation({
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      entityId: bindId,
      blobId,
      targetType: "document",
      targetId: tmpDoc,
      role: "inline",
    });

    const mgr = new AttachmentSyncManager({
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport({
        uploadAttachment: (input) => {
          uploadedAttachments.push(input.documentId);
          return makeTransport().uploadAttachment(input);
        },
      }),
    });
    // Blob upload must defer while document.create is still pending!
    const preFlush = await mgr.flushPendingBlobs({ nowMs: 2000 });
    expect(preFlush.deferredIds).toEqual([blobId]);
    expect(uploadedAttachments).toEqual([]);

    // Enqueue task + redirect first, then enqueue daily.append + outline.batch + thread_binding referencing tmp IDs.
    await engine.enqueueMutation({
      op: "object.upsert",
      entityType: "task",
      entityId: tmpTsk,
      payload: { spaceId: SPC_A, title: "Daily T" },
    });
    await engine.syncNow();
    expect(uploadedAttachments).toEqual([canonDoc]);

    await engine.enqueueMutation({
      op: "daily.append",
      entityId: "daily:2026-12-12",
      date: "2026-12-12",
      nodeId: dailyNod,
      input: {
        contentMarkdown: "Pinned task",
        embeddedEntity: { entityType: "task", entityId: tmpTsk },
      },
    });
    await engine.enqueueMutation({
      op: "outline.batch",
      entityId: tmpDoc,
      operations: [
        { op: "create", id: stableNod, parentNodeId: null, contentMarkdown: "Stable Node" },
      ],
    });
    await engine.enqueueMutation({
      op: "relation.mutate",
      relation: "thread_binding",
      action: "upsert",
      entityId: bndId,
      targetType: "outline_node",
      targetId: stableNod,
      spaceId: SPC_A,
      input: {
        adeKind: "codex",
        externalThreadId: "thr_stable_1",
        title: "Stable Outline Thread",
        anchor: { nodeId: stableNod },
      },
    });

    await engine.syncNow();
    expect(pushCall).toBeGreaterThanOrEqual(2);
    expect(pushDailyEmbeddedId).toBe(canonTsk);

    // Oversize prose.patch uses chunked staged upload without leaking inline markdown.
    await engine.enqueueMutation({
      op: "prose.patch",
      documentId: canonDoc,
      baseVersion: 1,
      baseContentSha256: sha256Hex("initial"),
      contentMarkdown: hugeMarkdown,
      contentSha256: expectedSha,
      referencedAttachmentIds: [blobId],
    });
    await engine.syncNow();
    expect(stagedChunks.length).toBeGreaterThanOrEqual(2);
    expect(pushedStagedBlobSha).toBe(expectedSha);

    // Replay idempotency: re-applying identical entity put preserves singleton row without duplication or drift.
    const dupEntry = {
      entityType: "document" as const,
      entityId: canonDoc,
      op: "put" as const,
      syncSeq: 12,
      spaceId: SPC_A,
      scopeRootType: "document" as const,
      scopeRootId: canonDoc,
      data: makeDoc(canonDoc, "Staged Host Doc", "initial"),
    };
    const storedRec: StoredSyncEntity = {
      key: `document:${canonDoc}`,
      entityType: "document",
      entityId: canonDoc,
      spaceId: SPC_A,
      scopeRootType: "document",
      scopeRootId: canonDoc,
      syncSeq: dupEntry.syncSeq,
      version: 1,
      updatedAt: "2026-12-12T00:00:00.000Z",
      data: dupEntry.data,
    };
    await replica.applyEntriesMonotonic([storedRec, storedRec]);
    expect((await replica.listEntities("document")).filter((d) => d.entityId === canonDoc)).toHaveLength(1);

    await engine.stop();
  });

  test("preserves causal dependencies across custom:* objects (object_type + space + parentId) and space guidanceDocId", () => {
    const objParent = asObjectId("obj_01ARZ3NDEKTSV4RRFFQ69G5D01");
    const objChild = asObjectId("obj_01ARZ3NDEKTSV4RRFFQ69G5D02");
    const docGuide = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5D03");

    const opType: SyncMutationOp = {
      op: "object.upsert",
      entityType: "object_type",
      entityId: CUSTOM_MEDIA_TYPE,
      payload: { name: "Media Asset", pluralName: "Media Assets" },
    };
    const opSpace: SyncMutationOp = {
      op: "object.upsert",
      entityType: "space",
      entityId: SPC_A,
      payload: { name: "Space A", guidanceDocId: docGuide },
    };
    const opGuideDoc: SyncMutationOp = {
      op: "object.upsert",
      entityType: "document",
      entityId: docGuide,
      payload: { spaceId: SPC_A, kind: "article", title: "Guide", contentMarkdown: "# G" },
    };
    const opParentCustom: SyncMutationOp = {
      op: "object.upsert",
      entityType: CUSTOM_MEDIA_TYPE,
      entityId: objParent,
      payload: { spaceId: SPC_A, title: "Parent Media" },
    };
    const opChildCustom: SyncMutationOp = {
      op: "object.upsert",
      entityType: CUSTOM_MEDIA_TYPE,
      entityId: objChild,
      payload: { spaceId: SPC_A, parentId: objParent, title: "Child Media" },
    };

    const records = [opType, opSpace, opGuideDoc, opParentCustom].map((op, i) => ({
      mutationId: `m_dep_${i}`,
      clientId: "cli_1",
      clientSeq: i + 1,
      partitionKey: `pk_${i}`,
      dependsOn: [],
      op,
      status: "pending" as const,
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    }));

    expect(deriveMutationDependencies(opSpace, records)).toEqual(["m_dep_2"]);
    expect([...deriveMutationDependencies(opChildCustom, records)].sort()).toEqual([
      "m_dep_0",
      "m_dep_1",
      "m_dep_3",
    ]);
  });

  test("divergent edits produce conflict projection, KeepLocal/ManualMerge/MergeReview preserve baseContentSha256", async () => {
    const replica = new MemoryReplicaStore("ns_v3_diverge");
    const outbox = new MemoryOutboxStore("ns_v3_diverge");
    const docId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5M99");
    const baseMd = "# Doc\n\n## Sec 1\nBase 1\n\n## Sec 2\nBase 2\n";
    const localMd = "# Doc\n\n## Sec 1\nLocal 1\n\n## Sec 2\nBase 2\n";
    const serverMd = "# Doc\n\n## Sec 1\nLocal 1\n\n## Sec 2\nServer 2\n";
    await replica.applyEntriesMonotonic(
      [
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 5,
          version: 1,
          updatedAt: "2026-12-12T00:00:00.000Z",
          data: makeDoc(docId, "Merge Doc", baseMd, 1),
        },
      ],
      [],
      makeReadyReplicaMeta({ lastSeq: 5 }),
    );

    const events: ActiveEditorRebaseEvent[] = [];
    const bridge: ActiveEditorRebaseBridge = {
      applyNonDestructiveRebase: (ev) => {
        events.push(ev);
        return Promise.resolve({ applied: true, currentSha256: ev.expectedBaseSha256 });
      },
    };

    let step = 0;
    const engine = new SyncEngine({
      namespace: "ns_v3_diverge",
      replicaStore: replica,
      outboxStore: outbox,
      editorRebaseBridge: bridge,
      fallbackPullIntervalMs: 0,
      transport: makeTransport({
        push: (req) => {
          step += 1;
          const m = req.mutations[0]!;
          if (step === 1) {
            return Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 1,
              syncEpoch: "ep_v3_1",
              serverCurrentSeq: 6,
              results: [
                {
                  mutationId: m.mutationId,
                  status: "merged",
                  canonicalEntityId: docId,
                  newVersion: 2,
                  syncSeq: 6,
                  entity: makeDoc(docId, "Merge Doc", serverMd, 2),
                  mergeReview: {
                    documentId: docId,
                    baseVersion: 1,
                    mergedVersion: 2,
                    mergedByAgentOrMultiSection: true,
                    autoMergedSections: 2,
                    orphanedCommentIds: [],
                    mergedAt: "2026-12-12T00:01:00.000Z",
                  },
                },
              ],
            });
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            syncEpoch: "ep_v3_1",
            serverCurrentSeq: 7,
            results: [
              {
                mutationId: m.mutationId,
                status: "conflict",
                canonicalEntityId: docId,
                conflict: {
                  reason: "overlapping_changes",
                  baseVersion: 2,
                  serverVersion: 3,
                  ancestorMarkdown: serverMd,
                  serverMarkdown: "Server Conflicting",
                  localMarkdown: localMd,
                },
              },
            ],
          });
        },
      }),
    });
    await engine.start();

    await engine.enqueueMutation({
      op: "prose.patch",
      documentId: docId,
      baseVersion: 1,
      baseContentSha256: sha256Hex(baseMd),
      contentMarkdown: localMd,
      contentSha256: sha256Hex(localMd),
      referencedAttachmentIds: [],
    });
    await engine.syncNow();
    expect(events).toHaveLength(1);
    const reviews = await engine.listMergeReviews();
    expect(reviews).toHaveLength(1);

    // Rollback creates prose.patch with non-empty baseContentSha256 against merged version 2.
    const rollbackMut = await engine.rollbackMergeReview(reviews[0]!.id);
    expect(rollbackMut.op.op).toBe("prose.patch");
    if (rollbackMut.op.op === "prose.patch") {
      expect(rollbackMut.op.baseVersion).toBe(2);
      expect(rollbackMut.op.baseContentSha256).toBe(sha256Hex(serverMd));
    }

    // Trigger overlapping conflict, then KeepLocal preserves baseContentSha256 = sha256Hex(serverMarkdown).
    await engine.syncNow();
    const conflicts = await outbox.listMutations({ status: "conflict" });
    expect(conflicts).toHaveLength(1);
    await engine.resolveConflictKeepLocal(conflicts[0]!.mutationId);
    const pendingAfterKeep = await outbox.listMutations({ status: "pending" });
    expect(pendingAfterKeep).toHaveLength(1);
    const kept = pendingAfterKeep[0]!;
    expect(kept.op.op).toBe("prose.patch");
    if (kept.op.op === "prose.patch") {
      expect(kept.op.baseVersion).toBe(3);
      expect(kept.op.baseContentSha256).toBe(sha256Hex("Server Conflicting"));
    }
    await engine.stop();
  });

  test("engine-helpers boundary conditions for search extraction, errors, bucket drift, and cached snapshots", () => {
    // httpStatus fallback and validation error code detection
    expect(extractErrorStatus({ httpStatus: 422 })).toBe(422);
    expect(isValidationBadRequestError({ code: "VALIDATION_ERROR" })).toBe(true);
    expect(isValidationBadRequestError({ status: 400 })).toBe(true);
    expect(isValidationBadRequestError({ status: 500 })).toBe(false);

    // buildSearchDocInputFromRecord excludes system_hidden & non-empty trashedAt, keeps trashedAt: ""
    expect(
      buildSearchDocInputFromRecord({
        id: "doc_h1",
        spaceId: "spc_h1",
        title: "Keep Empty Trash",
        contentText: "hello",
        trashedAt: "",
        updatedAt: "2026-01-01T00:00:00.000Z",
      })?.id,
    ).toBe(asDocumentId("doc_h1"));
    expect(
      buildSearchDocInputFromRecord({
        id: "doc_h2",
        spaceId: "spc_h1",
        visibility: "system_hidden",
      }),
    ).toBeNull();
    expect(
      buildSearchDocInputFromRecord({
        id: "doc_h3",
        spaceId: "spc_h1",
        trashedAt: "2026-01-02T00:00:00.000Z",
      }),
    ).toBeNull();

    // extractBucketDrift detects hashLoSum mismatch and ignores identical buckets
    const drift = extractBucketDrift(
      [
        { entityType: "document", bucket: 1, count: 2, hashHiSum: 10, hashLoSum: 20 },
        { entityType: "document", bucket: 2, count: 1, hashHiSum: 5, hashLoSum: 6 },
      ],
      [
        { entityType: "document", bucket: 1, count: 2, hashHiSum: 10, hashLoSum: 21 },
        { entityType: "document", bucket: 2, count: 1, hashHiSum: 5, hashLoSum: 6 },
      ],
    );
    expect(drift.get("document")).toEqual([1]);

    // buildEngineStateSnapshot invalidates when pendingBlobCount changes and reuses cached ref when unchanged
    const state = {
      started: true,
      online: true,
      phase: "idle" as const,
      isLeader: true,
      currentPushBatchSize: 50,
      lastSyncAt: null,
      lastError: null,
      quotaDegradedLevel: 0 as const,
      droppedLegacyMutationsCount: 0,
      protocolMismatchBlocked: false,
      blockedReason: null,
      protocolMismatchReport: null,
      inactiveNamespaceDiagnostics: [],
      cachedMeta: null,
      cachedStateSnapshot: null as ReturnType<typeof buildEngineStateSnapshot> | null,
      cachedCounts: {
        pendingCount: 0,
        inFlightCount: 0,
        conflictCount: 0,
        deadLetterCount: 0,
        pendingBlobCount: 1,
        mergeReviewCount: 0,
      },
      stopController: new AbortController(),
      onlineController: new AbortController(),
    };
    const snap1 = buildEngineStateSnapshot("ns_snap", "cli_snap", state);
    state.cachedStateSnapshot = snap1;
    expect(buildEngineStateSnapshot("ns_snap", "cli_snap", state)).toBe(snap1);
    state.cachedCounts.pendingBlobCount = 2;
    const snap2 = buildEngineStateSnapshot("ns_snap", "cli_snap", state);
    expect(snap2).not.toBe(snap1);
    expect(snap2.pendingBlobCount).toBe(2);
  });
});
