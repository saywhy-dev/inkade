import { describe, expect, test } from "bun:test";
import type {
  AttachmentId,
  CustomEntityType,
  DocumentArtifactId,
  DocumentAssetId,
  DocumentId,
  EntityAttachmentId,
  EntityCommentId,
  LinkId,
  OpenEntityType,
  OutlineNodeId,
  ProjectId,
  SpaceId,
  TaskId,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  type OutboxMutationRecord,
  type SyncEngineState,
} from "@inkade/sync-engine";
import { inkadeQueryKeys, queryCollectionKey } from "@inkade/sdk";
import {
  ObjectReplicaController,
  type ObjectReplicaSnapshot,
  type ReplicaInvalidationEvent,
} from "./object-replica.ts";

class RecordingInvalidationSink {
  readonly keys: (readonly unknown[])[] = [];

  invalidateQueries(filters: { readonly queryKey: readonly unknown[] }): void {
    this.keys.push(filters.queryKey);
  }

  hasKey(expected: readonly unknown[]): boolean {
    const serialized = JSON.stringify(expected);
    return this.keys.some((k) => JSON.stringify(k) === serialized);
  }

  clear(): void {
    this.keys.length = 0;
  }
}

function makeSyncState(overrides: Partial<SyncEngineState> = {}): SyncEngineState {
  return {
    phase: "idle",
    online: true,
    isLeader: true,
    namespace: "ns_test",
    clientId: "cli_test",
    serverInstanceId: "srv_1",
    syncEpoch: "epoch_1",
    lastSeq: 10,
    bootstrapComplete: true,
    pendingCount: 0,
    inFlightCount: 0,
    conflictCount: 0,
    deadLetterCount: 0,
    pendingBlobCount: 0,
    mergeReviewCount: 0,
    lastSyncAt: "2026-01-01T00:00:00.000Z",
    lastError: null,
    quotaDegradedLevel: 0,
    droppedLegacyMutationsCount: 0,
    ...overrides,
  };
}

function makeConflictMutation(
  mutationId: string,
  op: OutboxMutationRecord["op"],
  overrides: Partial<OutboxMutationRecord> = {},
): OutboxMutationRecord {
  return {
    mutationId,
    clientId: "c1",
    clientSeq: 1,
    partitionKey: "p1",
    dependsOn: [],
    op,
    status: "conflict",
    retryCount: 1,
    nextRetryAt: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:02:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
    ...overrides,
  };
}

describe("ObjectReplicaController", () => {
  test("tracks canonical aliases and conflict telemetry from outbox state", async () => {
    const replicaStore = new MemoryReplicaStore("ns_telemetry");
    const outboxStore = new MemoryOutboxStore("ns_telemetry");
    const sink = new RecordingInvalidationSink();
    let nowMs = 1_700_000_000_000;
    const controller = new ObjectReplicaController({
      replicaStore,
      outboxStore,
      invalidationSink: sink,
      now: () => nowMs,
    });
    const snapshots: ObjectReplicaSnapshot[] = [];
    controller.subscribe((snap) => snapshots.push(snap));

    const docId = "doc_1" as DocumentId;
    await outboxStore.putAlias("document", "cli_old", docId);
    await outboxStore.putAlias("document", "cli_same", "cli_same");

    const conflictDetail = {
      entityId: docId,
      serverVersion: 3,
      serverContentMarkdown: "server",
      localContentMarkdown: "local",
      baseVersion: 2,
      reason: "VERSION_CONFLICT",
      detectedAt: "2026-01-01T00:03:00.000Z",
    };
    await outboxStore.enqueue(
      makeConflictMutation(
        "m_detail",
        {
          op: "prose.patch",
          documentId: "cli_old" as DocumentId,
          baseVersion: 1,
          baseContentSha256: "a".repeat(64),
          referencedAttachmentIds: [],
          contentMarkdown: "local markdown",
        },
        { conflictDetail },
      ),
    );
    await outboxStore.enqueue(
      makeConflictMutation(
        "m_message",
        {
          op: "object.patch",
          entityType: "task",
          entityId: "tsk_1" as TaskId,
          patch: { title: "Task" },
        },
        { lastErrorMessage: "Task version conflict" },
      ),
    );
    await outboxStore.enqueue(
      makeConflictMutation("m_default", {
        op: "relation.mutate",
        relation: "entity_link",
        action: "delete",
        entityId: "lnk_1" as LinkId,
      }),
    );
    await outboxStore.enqueue(
      makeConflictMutation(
        "m_pending",
        {
          op: "object.patch",
          entityType: "task",
          entityId: "tsk_pending" as TaskId,
          patch: { title: "Pending" },
        },
        { status: "pending" },
      ),
    );

    // 1. refreshFromStores ingests aliases + conflict telemetry (non-conflict mutations skipped)
    await controller.refreshFromStores();
    expect(controller.resolveEntityId("document", "cli_old")).toBe(docId);
    expect(controller.resolveEntityId("document", "cli_same")).toBe("cli_same");
    expect(controller.getSnapshot().canonicalRedirects).toEqual({ "document:cli_old": docId });
    expect(controller.getSnapshot().conflictCount).toBe(3);
    expect(snapshots.length).toBeGreaterThan(0);

    const documentConflict = controller.listConflicts("document")[0];
    expect(documentConflict?.entityId).toBe(docId);
    expect(documentConflict?.reason).toBe("VERSION_CONFLICT");
    expect(documentConflict?.detectedAt).toBe("2026-01-01T00:03:00.000Z");
    expect(documentConflict?.detail?.serverVersion).toBe(3);

    const taskConflict = controller.listConflicts("task")[0];
    expect(taskConflict?.reason).toBe("Task version conflict");
    expect(taskConflict?.detectedAt).toBe("2026-01-01T00:02:00.000Z");
    expect(taskConflict?.detail).toBeUndefined();

    const linkConflict = controller.listConflicts("entity_link")[0];
    expect(linkConflict?.reason).toBe("Sync conflict");
    expect(controller.listConflicts("project")).toHaveLength(0);

    // 2. Snapshot identity is referentially stable until telemetry changes
    const stable = controller.getSnapshot();
    expect(Object.is(stable, controller.getSnapshot())).toBe(true);

    // 3. Manual conflict records normalize through canonical aliases and invalidate scoped keys
    nowMs += 5000;
    sink.clear();
    controller.recordConflict({
      entityType: "document",
      entityId: "cli_old",
      mutationId: "mut_manual",
      reason: "Manual conflict",
      detectedAt: "2026-01-01T00:04:00.000Z",
    });
    const manualConflict = controller
      .listConflicts("document")
      .find((conflict) => conflict.mutationId === "mut_manual");
    expect(manualConflict?.entityId).toBe(docId);
    expect(controller.listConflicts("document")).toHaveLength(1);
    expect(sink.hasKey(inkadeQueryKeys.document(docId))).toBe(true);
    expect(controller.getSnapshot().lastInvalidatedAt).toBe(new Date(nowMs).toISOString());
    expect(Object.is(stable, controller.getSnapshot())).toBe(false);

    expect(controller.resolveConflict("document", "cli_old")).toBe(true);
    expect(controller.resolveConflict("document", "cli_old")).toBe(false);
    expect(controller.listConflicts("document")).toHaveLength(0);

    // 4. Empty outbox state clears stale conflicts but keeps canonical aliases
    controller.syncFromOutboxState([]);
    expect(controller.getSnapshot().conflictCount).toBe(0);
    expect(controller.getSnapshot().canonicalRedirects).toEqual({ "document:cli_old": docId });

    // 5. Alias chains resolve transitively and cycles fail closed without hanging
    controller.syncFromOutboxState([], [
      { entityType: "task", clientEntityId: "task_a", canonicalEntityId: "task_b" },
      { entityType: "task", clientEntityId: "task_b", canonicalEntityId: "task_c" },
      { entityType: "document", clientEntityId: "doc_a", canonicalEntityId: "doc_b" },
      { entityType: "document", clientEntityId: "doc_b", canonicalEntityId: "doc_a" },
    ]);
    expect(controller.resolveEntityId("task", "task_a")).toBe("task_c");
    expect(controller.resolveEntityId("document", "doc_a")).toBe("doc_a");
    expect(controller.resolveEntityId("document", "doc_missing")).toBe("doc_missing");
  });

  test("refreshFromStores without an outbox store emits telemetry without throwing", async () => {
    const controller = new ObjectReplicaController();
    const snapshots: ObjectReplicaSnapshot[] = [];
    controller.subscribe((snap) => snapshots.push(snap));

    await controller.refreshFromStores();
    expect(snapshots).toHaveLength(1);
    expect(controller.getSnapshot().conflicts).toEqual([]);
    expect(controller.getSnapshot().canonicalRedirects).toEqual({});
  });

  test("emits scoped invalidations for Sync V3 built-in types, custom:* types, object_type, and object_blob canonical blobId", () => {
    const sink = new RecordingInvalidationSink();
    const controller = new ObjectReplicaController();
    controller.attachInvalidationSink(sink);

    const customType = "custom:invoice" as CustomEntityType;
    const targetDoc = "doc_target_9" as DocumentId;
    const canonicalBlob = "att_blob_99" as AttachmentId;

    // 1. object_blob carries canonical blobId + target objectType/objectId
    sink.clear();
    controller.handleReplicaChange({
      upserts: [
        {
          entityType: "object_blob",
          entityId: "eat_edge_1",
          data: {
            objectType: "document",
            objectId: targetDoc,
            blobId: canonicalBlob,
            role: "attachment",
          },
        },
      ],
    });
    expect(sink.hasKey(inkadeQueryKeys.attachmentsPrefix())).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.entityAttachmentsPrefix())).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.attachment(canonicalBlob))).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.document(targetDoc))).toBe(true);
    expect(
      sink.hasKey(
        inkadeQueryKeys.entityAttachments({
          entityType: "document",
          entityId: targetDoc,
          attachmentId: canonicalBlob,
        }),
      ),
    ).toBe(true);

    // 2. custom:* object invalidates object queries + scoped custom-object & entity-tags keys
    sink.clear();
    controller.handleReplicaChange({
      upserts: [
        {
          entityType: customType,
          entityId: "obj_inv_7",
          data: { title: "Invoice #7" },
        },
      ],
    });
    expect(sink.hasKey(inkadeQueryKeys.entitiesQueryPrefix())).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.viewQueryPrefix())).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.entityTags(customType, "obj_inv_7"))).toBe(true);
    expect(sink.hasKey(queryCollectionKey("custom-object", customType))).toBe(true);
    expect(sink.hasKey(queryCollectionKey("custom-object", customType, "obj_inv_7"))).toBe(true);

    // 3. object_type referencing custom:* invalidates schemas AND custom object caches
    sink.clear();
    controller.handleReplicaChange({
      upserts: [{ entityType: "object_type", entityId: customType, data: { typeId: customType } }],
    });
    expect(sink.hasKey(inkadeQueryKeys.propertySchemasPrefix())).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.schemaDiscoveryPrefix())).toBe(true);
    expect(sink.hasKey(queryCollectionKey("custom-object", customType))).toBe(true);

    // 4. Built-in matrix: outline_node, task, project, workflow_state, space, comment, link, tags
    const builtInTypes: Array<{
      readonly entityType: OpenEntityType;
      readonly entityId: string;
      readonly expectedKey: readonly unknown[];
      readonly data?: Record<string, unknown>;
      readonly scopeRootId?: string;
    }> = [
      {
        entityType: "document",
        entityId: "doc_outline",
        data: { kind: "outline" },
        expectedKey: queryCollectionKey("daily"),
      },
      {
        entityType: "outline_node",
        entityId: "nod_1",
        scopeRootId: targetDoc,
        expectedKey: inkadeQueryKeys.outlineNodes(targetDoc),
      },
      {
        entityType: "task",
        entityId: "tsk_1",
        expectedKey: inkadeQueryKeys.task("tsk_1" as TaskId),
      },
      {
        entityType: "project",
        entityId: "prj_1",
        expectedKey: inkadeQueryKeys.project("prj_1" as ProjectId),
      },
      {
        entityType: "space",
        entityId: "spc_2",
        expectedKey: inkadeQueryKeys.space("spc_2" as SpaceId),
      },
      {
        entityType: "workflow_state",
        entityId: "wst_1",
        expectedKey: inkadeQueryKeys.workflowStatesPrefix(),
      },
      {
        entityType: "entity_comment",
        entityId: "cmt_1",
        data: { targetType: "document", targetId: targetDoc },
        expectedKey: inkadeQueryKeys.entityCommentThreadsPrefix("document", targetDoc),
      },
      {
        entityType: "entity_link",
        entityId: "lnk_1",
        data: { sourceId: targetDoc },
        expectedKey: inkadeQueryKeys.backlinks(targetDoc),
      },
      {
        entityType: "workspace_tag",
        entityId: "tag_1",
        expectedKey: inkadeQueryKeys.tags(),
      },
      {
        entityType: "saved_view",
        entityId: "viw_1",
        expectedKey: inkadeQueryKeys.savedViews(),
      },
    ];

    for (const tc of builtInTypes) {
      sink.clear();
      controller.handleReplicaChange({
        deletes: [
          {
            entityType: tc.entityType,
            entityId: tc.entityId,
            ...(tc.scopeRootId ? { scopeRootId: tc.scopeRootId } : {}),
            ...(tc.data ? { data: tc.data } : {}),
          },
        ],
      });
      expect(sink.hasKey(tc.expectedKey)).toBe(true);
    }
  });

  test("handleSyncEngineState skips unchanged transitions and invalidates on seq advance or bootstrap ready", () => {
    const sink = new RecordingInvalidationSink();
    const controller = new ObjectReplicaController({ invalidationSink: sink });

    const s1 = makeSyncState({ lastSeq: 10, bootstrapComplete: false, pendingCount: 2 });
    expect(controller.handleSyncEngineState(s1)).toBeNull();

    // Unchanged state produces no invalidation
    expect(controller.handleSyncEngineState(s1)).toBeNull();

    // Intermediate multi-page bootstrap progress (bootstrapComplete still false) must not trigger
    // seqAdvanced or business-reset invalidation storms.
    const bootstrapController = new ObjectReplicaController({ invalidationSink: sink });
    expect(
      bootstrapController.handleSyncEngineState(
        makeSyncState({ lastSeq: 0, bootstrapComplete: false, phase: "bootstrapping", pendingCount: 0 }),
      ),
    ).toBeNull();
    expect(
      bootstrapController.handleSyncEngineState(
        makeSyncState({ lastSeq: 11, bootstrapComplete: false, phase: "bootstrapping", pendingCount: 0 }),
      ),
    ).toBeNull();
    expect(
      bootstrapController.handleSyncEngineState(
        makeSyncState({ lastSeq: 11, bootstrapComplete: false, phase: "idle", pendingCount: 0 }),
      ),
    ).toBeNull();
    expect(sink.keys).toHaveLength(0);

    // Transition to bootstrapComplete + outbox drain + seq advance triggers invalidation
    const s2 = makeSyncState({ lastSeq: 12, bootstrapComplete: true, pendingCount: 0 });
    const ev = controller.handleSyncEngineState(s2);
    expect(ev).not.toBeNull();
    expect(sink.hasKey(inkadeQueryKeys.documentsPrefix())).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.tasksPrefix())).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.projectsPrefix())).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.workspaceSummary())).toBe(true);

    // Individual transition triggers: conflictCount change ONLY, and pendingCount drain ONLY
    sink.clear();
    const evConflictOnly = controller.handleSyncEngineState(
      makeSyncState({ lastSeq: 12, bootstrapComplete: true, pendingCount: 0, conflictCount: 1 }),
    );
    expect(evConflictOnly).not.toBeNull();

    controller.handleSyncEngineState(
      makeSyncState({ lastSeq: 12, bootstrapComplete: true, pendingCount: 2, conflictCount: 1 }),
    );
    sink.clear();
    // Transitioning from pending -> in_flight must NOT emit outboxDrained prematurely.
    expect(
      controller.handleSyncEngineState(
        makeSyncState({ lastSeq: 12, bootstrapComplete: true, pendingCount: 0, inFlightCount: 1, conflictCount: 1 }),
      ),
    ).toBeNull();
    expect(sink.keys).toHaveLength(0);

    const evDrainOnly = controller.handleSyncEngineState(
      makeSyncState({ lastSeq: 12, bootstrapComplete: true, pendingCount: 0, inFlightCount: 0, conflictCount: 1 }),
    );
    expect(evDrainOnly).not.toBeNull();
    expect(sink.hasKey(inkadeQueryKeys.documentsPrefix())).toBe(false);

    // bootstrapComplete transition while outbox has pending mutations must defer business reset until drain
    controller.handleSyncEngineState(
      makeSyncState({ lastSeq: 12, bootstrapComplete: false, phase: "bootstrapping", pendingCount: 1 }),
    );
    sink.clear();
    expect(
      controller.handleSyncEngineState(
        makeSyncState({ lastSeq: 13, bootstrapComplete: true, phase: "idle", pendingCount: 1 }),
      ),
    ).toBeNull();
    expect(sink.hasKey(inkadeQueryKeys.tasksPrefix())).toBe(false);
    expect(sink.hasKey(inkadeQueryKeys.documentsPrefix())).toBe(false);

    const evDeferredReset = controller.handleSyncEngineState(
      makeSyncState({ lastSeq: 13, bootstrapComplete: true, phase: "idle", pendingCount: 0 }),
    );
    expect(evDeferredReset).not.toBeNull();
    expect(sink.hasKey(inkadeQueryKeys.tasksPrefix())).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.documentsPrefix())).toBe(true);
  });

  test("covers every Sync V3 mutation family for conflict telemetry plus orphan attachment fallbacks", () => {
    const sink = new RecordingInvalidationSink();
    const controller = new ObjectReplicaController({ invalidationSink: sink });

    const ops: OutboxMutationRecord[] = [
      makeConflictMutation("mo_upsert", {
        op: "object.upsert",
        entityType: "project",
        entityId: "prj_up" as ProjectId,
        payload: { spaceId: "spc_1" as SpaceId, name: "Upserted" },
      }),
      makeConflictMutation("mo_patch", {
        op: "object.patch",
        entityType: "document",
        entityId: "doc_patch" as DocumentId,
        patch: { title: "Patched" },
      }),
      makeConflictMutation("mo_lifecycle", {
        op: "object.lifecycle",
        entityType: "task",
        entityId: "tsk_life" as TaskId,
        transition: "archive",
      }),
      makeConflictMutation("mo_prose", {
        op: "prose.patch",
        documentId: "doc_prose" as DocumentId,
        baseVersion: 1,
        baseContentSha256: "a".repeat(64),
        referencedAttachmentIds: [],
        contentMarkdown: "local markdown",
      }),
      makeConflictMutation("mo_outline", {
        op: "outline.batch",
        entityId: "doc_outline" as DocumentId,
        operations: [],
      }),
      makeConflictMutation("mo_blob", {
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: "eat_1" as EntityAttachmentId,
        blobId: "att_5" as AttachmentId,
        targetType: "document",
        targetId: "doc_1",
        role: "attachment",
      }),
      makeConflictMutation("mo_link", {
        op: "relation.mutate",
        relation: "entity_link",
        action: "create",
        entityId: "lnk_1" as LinkId,
        input: { srcType: "document", srcId: "doc_1", dstType: "document", dstId: "doc_2" },
      }),
      makeConflictMutation("mo_daily", {
        op: "daily.append",
        entityId: "daily:2026-01-01",
        date: "2026-01-01",
        nodeId: "nod_daily" as OutlineNodeId,
        input: { contentMarkdown: "Daily note" },
      }),
      makeConflictMutation(
        "mo_blocked",
        {
          op: "object.upsert",
          entityType: "project",
          entityId: "prj_applied" as ProjectId,
          payload: { spaceId: "spc_1" as SpaceId, name: "Applied" },
        },
        { status: "blocked_by_dependency" },
      ),
    ];

    controller.syncFromOutboxState(ops);
    expect(controller.listConflicts().map((c) => `${c.entityType}:${c.entityId}`).sort()).toEqual([
      "document:daily:2026-01-01",
      "document:doc_outline",
      "document:doc_patch",
      "document:doc_prose",
      "entity_link:lnk_1",
      "object_blob:eat_1",
      "project:prj_up",
      "task:tsk_life",
    ]);

    // Empty objectId + missing target on object_blob & attachment_meta & builtin matrix completion
    sink.clear();
    controller.handleReplicaChange({
      upserts: [
        {
          entityType: "object_blob",
          entityId: "att_orphan",
          data: { objectType: "document", objectId: "", blobId: "att_canon_only" },
        },
        {
          entityType: "attachment_meta",
          entityId: "att_meta_1",
          data: { entityType: "task", entityId: "tsk_attached" },
        },
        { entityType: "attachment_meta", entityId: "att_meta_orphan", data: {} },
        { entityType: "workspace", entityId: "ws_1" },
        { entityType: "object_type", entityId: "task", data: { typeId: "task" } },
        { entityType: "document_asset", entityId: "ast_1", scopeRootId: "doc_1" },
        { entityType: "document_artifact", entityId: "art_1", scopeRootId: "doc_1" },
        { entityType: "thread_binding", entityId: "bnd_1" },
        { entityType: "user_preferences", entityId: "pref_1" },
        { entityType: "unknown_future_entity" as OpenEntityType, entityId: "unk_1" },
      ],
    });
    expect(sink.hasKey(inkadeQueryKeys.attachment("att_canon_only" as AttachmentId))).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.document("" as DocumentId))).toBe(false);
    expect(sink.hasKey(inkadeQueryKeys.task("tsk_attached" as TaskId))).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.attachmentsPrefix())).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.workspaces())).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.entitiesQueryPrefix())).toBe(true);
  });

  test("[P1-3] attachInvalidationSink returns safe unsubscribe that ignores superseded sinks", () => {
    const controller = new ObjectReplicaController();
    const sinkA = new RecordingInvalidationSink();
    const sinkB = new RecordingInvalidationSink();

    const detachNull = controller.attachInvalidationSink(null);
    detachNull();

    const detachA = controller.attachInvalidationSink(sinkA);
    const detachB = controller.attachInvalidationSink(sinkB);

    // Calling old cleanup must not detach newer sinkB
    detachA();
    controller.handleReplicaChange({
      upserts: [{ entityType: "task", entityId: "tsk_attach_1" }],
    });
    expect(sinkA.keys).toHaveLength(0);
    expect(sinkB.hasKey(inkadeQueryKeys.task("tsk_attach_1" as TaskId))).toBe(true);

    sinkB.clear();
    detachB();
    controller.handleReplicaChange({
      upserts: [{ entityType: "task", entityId: "tsk_attach_2" }],
    });
    expect(sinkB.keys).toHaveLength(0);
  });

  test("handleLocalProjection projects documents and outline nodes, tolerating store errors and empty events", async () => {
    const replicaStore = new MemoryReplicaStore("ns_projection");
    const docId = "doc_projected" as DocumentId;
    await replicaStore.applyEntriesMonotonic([
      {
        key: `document:${docId}`,
        entityType: "document",
        entityId: docId,
        spaceId: "spc_1" as SpaceId,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 5,
        version: 2,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { title: "Projected" },
      },
    ]);
    const sink = new RecordingInvalidationSink();
    const controller = new ObjectReplicaController({ replicaStore });

    const event = await controller.handleLocalProjection(
      {
        kind: "merge_review_rollback",
        action: "rollback_merge_review",
        documentIds: [docId],
        outlineNode: { nodeId: "nod_projected", documentId: docId },
      },
      sink,
    );
    expect(event?.reason).toBe("merge_review_rollback");
    expect(event?.entityTypes).toContain("document");
    expect(event?.entityTypes).toContain("outline_node");
    expect(sink.hasKey(inkadeQueryKeys.document(docId))).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.outlineNodes(docId))).toBe(true);

    expect(
      await controller.handleLocalProjection({
        kind: "conflict_resolution",
        action: "keep_local",
        documentIds: [],
      }),
    ).toBeNull();

    // Replica store failures must degrade to projection without entity payloads
    const throwingReplicaStore = new MemoryReplicaStore("ns_projection_throw");
    throwingReplicaStore.getEntity = () => Promise.reject(new Error("replica unavailable"));
    const throwingController = new ObjectReplicaController({
      replicaStore: throwingReplicaStore,
    });
    const degraded = await throwingController.handleLocalProjection(
      { kind: "conflict_resolution", action: "accept_server", documentIds: [docId] },
      sink,
    );
    expect(degraded?.entityTypes).toEqual(["document"]);
  });

  test("[P1-6] handleReplicaChange reset invalidates business prefixes and resolves entity types", () => {
    const controller = new ObjectReplicaController();
    const resetSink = new RecordingInvalidationSink();
    const events: ReplicaInvalidationEvent[] = [];
    controller.subscribeInvalidations((event) => events.push(event));

    const resetEvent = controller.handleReplicaChange({ reset: true, reason: "replica_reset" }, resetSink);
    expect(resetEvent.reason).toBe("replica_reset");
    expect(resetEvent.entityTypes).toEqual([]);
    for (const key of [
      inkadeQueryKeys.documentsPrefix(),
      inkadeQueryKeys.documentPrefix(),
      inkadeQueryKeys.tasksPrefix(),
      inkadeQueryKeys.taskPrefix(),
      inkadeQueryKeys.projectsPrefix(),
      inkadeQueryKeys.projectPrefix(),
      queryCollectionKey("custom-object"),
      inkadeQueryKeys.entitiesQueryPrefix(),
      inkadeQueryKeys.viewQueryPrefix(),
    ]) {
      expect(resetSink.hasKey(key)).toBe(true);
    }
    expect(events).toHaveLength(1);
    expect(events[0]?.queryKeys.length).toBeGreaterThan(0);

    const attachedSink = new RecordingInvalidationSink();
    controller.attachInvalidationSink(attachedSink);
    const deltaEvent = controller.handleReplicaChange({
      upserts: [{ entityType: "task", entityId: "tsk_delta" }],
      deletes: [{ entityType: "project", entityId: "prj_delta" }],
    });
    expect(deltaEvent.reason).toBe("replica_delta");
    expect([...deltaEvent.entityTypes].sort()).toEqual(["project", "task"]);
    expect(attachedSink.hasKey(inkadeQueryKeys.task("tsk_delta" as TaskId))).toBe(true);
    expect(attachedSink.hasKey(inkadeQueryKeys.project("prj_delta" as ProjectId))).toBe(true);
  });

  test("covers all 38 entity types including aliases, non-sync server entities, and scopeRootId fallbacks", () => {
    const sink = new RecordingInvalidationSink();
    const controller = new ObjectReplicaController({ invalidationSink: sink });
    const docId = "doc_cov_1" as DocumentId;
    const taskId = "tsk_cov_1" as TaskId;
    const projectId = "prj_cov_1" as ProjectId;
    const assetId = "ast_cov_1" as DocumentAssetId;
    const artifactId = "art_cov_1" as DocumentArtifactId;
    const commentId = "cmt_cov_1" as EntityCommentId;
    const customType = "custom:deal" as CustomEntityType;

    const matrix: ReadonlyArray<{
      readonly entityType: OpenEntityType;
      readonly entityId: string;
      readonly scopeRootType?: OpenEntityType;
      readonly scopeRootId?: string;
      readonly data?: Record<string, unknown>;
      readonly expected: readonly (readonly unknown[])[];
      readonly forbidden?: readonly (readonly unknown[])[];
    }> = [
      { entityType: "workspace", entityId: "ws_1", expected: [inkadeQueryKeys.workspaces(), inkadeQueryKeys.whoami(), inkadeQueryKeys.workspaceSummary()] },
      { entityType: "workspace_member" as OpenEntityType, entityId: "mem_1", expected: [inkadeQueryKeys.workspaceMembersPrefix(), inkadeQueryKeys.workspaces()] },
      { entityType: "document", entityId: docId, data: { kind: "article" }, expected: [inkadeQueryKeys.document(docId), inkadeQueryKeys.documentsPrefix()], forbidden: [queryCollectionKey("daily")] },
      { entityType: "document", entityId: docId, data: { kind: "outline" }, expected: [inkadeQueryKeys.document(docId), queryCollectionKey("daily")] },
      { entityType: "outline_node", entityId: "nod_1", data: { documentId: docId }, expected: [inkadeQueryKeys.outlineNodes(docId), queryCollectionKey("daily")] },
      { entityType: "task", entityId: taskId, expected: [inkadeQueryKeys.task(taskId), inkadeQueryKeys.tasksPrefix()] },
      { entityType: "task_reminder", entityId: "trm_1", scopeRootId: taskId, expected: [inkadeQueryKeys.task(taskId), inkadeQueryKeys.taskReminders(taskId)] },
      { entityType: "task_reminder", entityId: "trm_2", expected: [inkadeQueryKeys.tasksPrefix()], forbidden: [inkadeQueryKeys.task(taskId)] },
      { entityType: "focus_session", entityId: "fcs_1", scopeRootId: taskId, expected: [inkadeQueryKeys.task(taskId), inkadeQueryKeys.taskFocusSessions(taskId)] },
      { entityType: "project", entityId: projectId, expected: [inkadeQueryKeys.project(projectId), inkadeQueryKeys.projectsPrefix()] },
      { entityType: "project_milestone", entityId: "mls_1", scopeRootId: projectId, expected: [inkadeQueryKeys.project(projectId), inkadeQueryKeys.projectMilestones(projectId)] },
      { entityType: "project_milestone", entityId: "mls_2", expected: [inkadeQueryKeys.projectPrefix(), inkadeQueryKeys.projectMilestonesPrefix()] },
      { entityType: "workflow_state", entityId: "wst_1", expected: [inkadeQueryKeys.workflowStatesPrefix(), queryCollectionKey("tasks")] },
      { entityType: "space", entityId: "spc_cov_1", expected: [inkadeQueryKeys.space("spc_cov_1" as SpaceId), inkadeQueryKeys.spaceSummary("spc_cov_1" as SpaceId)] },
      { entityType: "entity_tag", entityId: "etg_1", expected: [inkadeQueryKeys.tags(), inkadeQueryKeys.entityTagsPrefix()] },
      { entityType: "workspace_tag", entityId: "tag_1", expected: [inkadeQueryKeys.tags(), inkadeQueryKeys.entityTagsPrefix()] },
      { entityType: "entity_comment", entityId: commentId, scopeRootType: "document", scopeRootId: docId, expected: [inkadeQueryKeys.entityComment(commentId), inkadeQueryKeys.entityCommentThreadsPrefix("document", docId), inkadeQueryKeys.inboxFeedPrefix()] },
      { entityType: "entity_link", entityId: "lnk_1", scopeRootId: docId, expected: [inkadeQueryKeys.entityLinksPrefix(), inkadeQueryKeys.backlinks(docId)] },
      { entityType: "object_blob", entityId: "eat_cov", scopeRootType: "document", scopeRootId: docId, expected: [inkadeQueryKeys.attachment("eat_cov" as AttachmentId), inkadeQueryKeys.document(docId), inkadeQueryKeys.entityAttachments({ entityType: "document", entityId: docId, attachmentId: "eat_cov" as AttachmentId })] },
      { entityType: "attachment_meta", entityId: "att_cov", scopeRootType: "task", scopeRootId: taskId, expected: [inkadeQueryKeys.attachment("att_cov" as AttachmentId), inkadeQueryKeys.task(taskId)] },
      { entityType: "entity_property_schema", entityId: "prs_1", expected: [inkadeQueryKeys.propertySchemasPrefix(), inkadeQueryKeys.schemaDiscoveryPrefix()] },
      { entityType: "entity_property_index", entityId: "pri_1", expected: [inkadeQueryKeys.propertySchemasPrefix(), inkadeQueryKeys.schemaDiscoveryPrefix()] },
      { entityType: "document_template", entityId: "tpl_1", expected: [inkadeQueryKeys.templatesPrefix()] },
      { entityType: "template" as OpenEntityType, entityId: "tpl_2", expected: [inkadeQueryKeys.templatesPrefix()] },
      { entityType: "saved_view", entityId: "viw_1", expected: [inkadeQueryKeys.savedViews()] },
      { entityType: "user_preferences", entityId: "usr_1", expected: [inkadeQueryKeys.preferences()] },
      { entityType: "preferences" as OpenEntityType, entityId: "usr_1", expected: [inkadeQueryKeys.preferences()] },
      { entityType: "context_pack", entityId: "cpk_1", expected: [inkadeQueryKeys.contextPacks(), inkadeQueryKeys.connectStatus()] },
      { entityType: "calendar_event", entityId: "cal_1", expected: [inkadeQueryKeys.calendarSubscriptions(), queryCollectionKey("calendar-events")] },
      { entityType: "thread_binding", entityId: "bnd_1", expected: [queryCollectionKey("thread-bindings"), queryCollectionKey("bridge-sessions")] },
      { entityType: "document_asset", entityId: assetId, scopeRootId: docId, expected: [inkadeQueryKeys.pdfAssets(), inkadeQueryKeys.pdfAsset(assetId), inkadeQueryKeys.pdfAssetByDocument(docId)] },
      { entityType: "document_asset", entityId: assetId, expected: [inkadeQueryKeys.pdfAssets(), inkadeQueryKeys.pdfAsset(assetId)], forbidden: [inkadeQueryKeys.pdfAssetByDocument(docId)] },
      { entityType: "document_artifact", entityId: artifactId, scopeRootId: docId, expected: [inkadeQueryKeys.artifact(artifactId), inkadeQueryKeys.artifacts(docId)] },
      { entityType: "artifact" as OpenEntityType, entityId: artifactId, scopeRootId: docId, expected: [inkadeQueryKeys.artifact(artifactId), inkadeQueryKeys.artifacts(docId)] },
      { entityType: "rss_feed" as OpenEntityType, entityId: "rss_1", expected: [inkadeQueryKeys.rssFeeds()] },
      { entityType: "ingest_webhook" as OpenEntityType, entityId: "whk_1", expected: [inkadeQueryKeys.ingestWebhooks()] },
      { entityType: "briefing_job" as OpenEntityType, entityId: "bj_1", expected: [inkadeQueryKeys.briefingJobs(), queryCollectionKey("briefing-runs")] },
      { entityType: "briefing_run" as OpenEntityType, entityId: "br_1", expected: [inkadeQueryKeys.briefingJobs(), queryCollectionKey("briefing-runs")] },
      { entityType: "api_token" as OpenEntityType, entityId: "tok_1", expected: [inkadeQueryKeys.tokens(), inkadeQueryKeys.whoami(), inkadeQueryKeys.connectStatus()] },
      { entityType: "audit_log" as OpenEntityType, entityId: "aud_1", expected: [queryCollectionKey("audit-logs"), queryCollectionKey("audit-batches")] },
      { entityType: "object_type", entityId: customType, expected: [inkadeQueryKeys.propertySchemasPrefix(), queryCollectionKey("custom-object", customType)] },
      { entityType: customType, entityId: "obj_1", expected: [inkadeQueryKeys.entitiesQueryPrefix(), inkadeQueryKeys.entityTags(customType, "obj_1"), queryCollectionKey("custom-object", customType), queryCollectionKey("custom-object", customType, "obj_1")] },
    ];

    for (const tc of matrix) {
      sink.clear();
      controller.handleReplicaChange({
        upserts: [
          {
            entityType: tc.entityType,
            entityId: tc.entityId,
            ...(tc.scopeRootType ? { scopeRootType: tc.scopeRootType } : {}),
            ...(tc.scopeRootId ? { scopeRootId: tc.scopeRootId } : {}),
            ...(tc.data ? { data: tc.data } : {}),
          },
        ],
      });
      for (const expectedKey of tc.expected) {
        expect(sink.hasKey(expectedKey)).toBe(true);
      }
      for (const forbiddenKey of tc.forbidden ?? []) {
        expect(sink.hasKey(forbiddenKey)).toBe(false);
      }
    }

    // Unknown entity fallback must stay minimal and never trigger a full-store reset
    sink.clear();
    controller.handleReplicaChange({
      upserts: [{ entityType: "unknown_future_entity" as OpenEntityType, entityId: "x" }],
    });
    expect(sink.keys.map((k) => JSON.stringify(k)).sort()).toEqual(
      [inkadeQueryKeys.entitiesQueryPrefix(), inkadeQueryKeys.workspaceSummary()]
        .map((k) => JSON.stringify(k))
        .sort(),
    );

    // suppressSyncEngineStateInvalidation updates snapshot without emitting invalidations
    const suppressedSink = new RecordingInvalidationSink();
    const suppressed = new ObjectReplicaController({
      invalidationSink: suppressedSink,
      suppressSyncEngineStateInvalidation: true,
    });
    expect(
      suppressed.handleSyncEngineState(makeSyncState({ lastSeq: 1, bootstrapComplete: false, phase: "bootstrapping" })),
    ).toBeNull();
    expect(
      suppressed.handleSyncEngineState(makeSyncState({ lastSeq: 5, bootstrapComplete: true, phase: "idle" })),
    ).toBeNull();
    expect(suppressedSink.keys).toHaveLength(0);
    expect(suppressed.getSnapshot().syncState?.lastSeq).toBe(5);
    // Regression in lastSeq also triggers deferred business reset once outbox drains
    const resetCtrl = new ObjectReplicaController({ invalidationSink: suppressedSink });
    resetCtrl.handleSyncEngineState(makeSyncState({ lastSeq: 10, bootstrapComplete: true, pendingCount: 0 }));
    suppressedSink.clear();
    expect(resetCtrl.handleSyncEngineState(makeSyncState({ lastSeq: 4, bootstrapComplete: true, pendingCount: 1 }))).toBeNull();
    expect(resetCtrl.handleSyncEngineState(makeSyncState({ lastSeq: 4, bootstrapComplete: true, pendingCount: 0 }))).not.toBeNull();
    expect(suppressedSink.hasKey(inkadeQueryKeys.documentsPrefix())).toBe(true);
  });
});
