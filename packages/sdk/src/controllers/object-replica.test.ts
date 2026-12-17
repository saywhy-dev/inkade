import { describe, expect, test } from "bun:test";
import type {
  AttachmentId,
  CustomEntityType,
  DocumentId,
  EntityAttachmentId,
  OpenEntityType,
  ProjectId,
  SpaceId,
  TaskId,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  type OutboxMutationRecord,
  type StoredSyncEntity,
  type SyncEngineState,
} from "@inkade/sync-engine";
import { inkadeQueryKeys, queryCollectionKey } from "../query-keys.ts";
import { ObjectReplicaController, type ReplicaInvalidationEvent } from "./object-replica.ts";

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

describe("ObjectReplicaController", () => {
  test("supports optimisticCreate, canonical ID settlement redirect, dual invalidation, and rollback", async () => {
    const replicaStore = new MemoryReplicaStore("ns_opt");
    const outboxStore = new MemoryOutboxStore("ns_opt");
    const sink = new RecordingInvalidationSink();
    let nowMs = 1_700_000_000_000;
    const events: ReplicaInvalidationEvent[] = [];

    const controller = new ObjectReplicaController({
      replicaStore,
      outboxStore,
      invalidationSink: sink,
      now: () => nowMs,
    });
    controller.subscribeInvalidations((ev) => events.push(ev));

    const tempId = "cli_doc_tmp_1" as DocumentId;
    const canonicalId = "doc_01JCANONICAL" as DocumentId;

    const entry = await controller.optimisticCreate({
      entityType: "document",
      clientEntityId: tempId,
      spaceId: "spc_1" as SpaceId,
      data: { title: "Local Note", kind: "article", contentMarkdown: "hello" },
    });

    expect(entry.settled).toBe(false);
    expect(controller.getSnapshot().optimisticCount).toBe(1);
    expect(sink.hasKey(inkadeQueryKeys.document(tempId))).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.documentsPrefix())).toBe(true);

    const viewBeforeSettle = await controller.readEntityWithOverlay("document", tempId);
    expect(viewBeforeSettle?.resolvedEntityId).toBe(tempId);
    expect(viewBeforeSettle?.isOptimistic).toBe(true);
    expect(viewBeforeSettle?.hasPendingOverlay).toBe(true);
    expect(viewBeforeSettle?.data.title).toBe("Local Note");

    sink.clear();
    nowMs += 5000;
    await controller.settleCanonicalId({
      entityType: "document",
      clientEntityId: tempId,
      canonicalEntityId: canonicalId,
      syncSeq: 42,
      version: 1,
    });

    expect(controller.resolveEntityId("document", tempId)).toBe(canonicalId);
    expect(controller.getSnapshot().optimisticCount).toBe(0);
    expect(controller.getSnapshot().canonicalRedirects[`document:${tempId}`]).toBe(canonicalId);
    // Both temp and canonical keys are invalidated atomically
    expect(sink.hasKey(inkadeQueryKeys.document(tempId))).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.document(canonicalId))).toBe(true);

    expect(await replicaStore.getEntity("document", tempId)).toBeNull();
    const canonicalStored = await replicaStore.getEntity("document", canonicalId);
    expect(canonicalStored?.syncSeq).toBe(42);

    const redirectedView = await controller.readEntityWithOverlay("document", tempId);
    expect(redirectedView?.resolvedEntityId).toBe(canonicalId);
    expect(redirectedView?.isOptimistic).toBe(false);

    // Rollback removes temp entity from store and tracking
    const rollbackTemp = "cli_doc_rollback" as DocumentId;
    await controller.optimisticCreate({
      entityType: "document",
      clientEntityId: rollbackTemp,
      data: { title: "Discard Me" },
    });
    expect(await replicaStore.getEntity("document", rollbackTemp)).not.toBeNull();

    sink.clear();
    await controller.rollbackOptimistic("document", rollbackTemp);
    expect(await replicaStore.getEntity("document", rollbackTemp)).toBeNull();
    expect(await controller.readEntityWithOverlay("document", rollbackTemp)).toBeNull();
    expect(sink.hasKey(inkadeQueryKeys.document(rollbackTemp))).toBe(true);
    expect(events.length).toBeGreaterThanOrEqual(3);
  });

  test("manages pending overlays, conflict tracking, and outbox/store synchronization", async () => {
    const replicaStore = new MemoryReplicaStore("ns_overlay");
    const outboxStore = new MemoryOutboxStore("ns_overlay");
    const controller = new ObjectReplicaController({ replicaStore, outboxStore });

    const docId = "doc_1" as DocumentId;
    await replicaStore.applyEntriesMonotonic([
      {
        key: `document:${docId}`,
        entityType: "document",
        entityId: docId,
        spaceId: "spc_1" as SpaceId,
        scopeRootType: null,
        scopeRootId: null,
        syncSeq: 5,
        version: 2,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { title: "Server Title", summary: "Original" },
      },
    ]);

    controller.applyPendingOverlay("document", docId, { title: "Pending Title" });
    expect(controller.getPendingOverlay("document", docId)).toEqual({ title: "Pending Title" });

    const view = await controller.readEntityWithOverlay("document", docId);
    expect(view?.hasPendingOverlay).toBe(true);
    expect(view?.data).toEqual({ title: "Pending Title", summary: "Original" });

    controller.recordConflict({
      entityType: "document",
      entityId: docId,
      mutationId: "mut_1",
      reason: "VERSION_CONFLICT",
      detectedAt: "2026-01-01T00:01:00.000Z",
    });
    expect(controller.listConflicts("document")).toHaveLength(1);
    expect(controller.listConflicts("task")).toHaveLength(0);
    expect((await controller.readEntityWithOverlay("document", docId))?.hasConflict).toBe(true);

    expect(controller.resolveConflict("document", docId)).toBe(true);
    expect(controller.resolveConflict("document", docId)).toBe(false);
    expect(controller.clearPendingOverlay("document", docId)).toBe(true);
    expect(controller.getPendingOverlay("document", docId)).toBeNull();
    expect((await controller.readEntityWithOverlay("document", docId))?.data).toEqual({
      title: "Server Title",
      summary: "Original",
    });

    // Outbox ingestion across mutation families + aliases
    await outboxStore.putAlias("document", "cli_old", "doc_canonical");
    const mutations: OutboxMutationRecord[] = [
      {
        mutationId: "m1",
        clientId: "c1",
        clientSeq: 1,
        partitionKey: "p1",
        dependsOn: [],
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: "cli_old" as DocumentId,
          patch: { title: "Aliased Pending Edit" },
        },
      },
      {
        mutationId: "m2",
        clientId: "c1",
        clientSeq: 2,
        partitionKey: "p1",
        dependsOn: [],
        status: "conflict",
        retryCount: 1,
        nextRetryAt: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:02:00.000Z",
        lastErrorMessage: "Conflict on doc",
        op: {
          op: "prose.patch",
          documentId: docId,
          baseVersion: 2,
          baseContentSha256: "a".repeat(64),
          referencedAttachmentIds: [],
          contentMarkdown: "local markdown",
        },
      },
    ];
    for (const m of mutations) {
      await outboxStore.enqueue(m);
    }

    await controller.refreshFromStores();
    expect(controller.resolveEntityId("document", "cli_old")).toBe("doc_canonical");
    expect(controller.getPendingOverlay("document", "doc_canonical")).toEqual({
      title: "Aliased Pending Edit",
    });
    expect(controller.listConflicts("document")).toHaveLength(1);
    expect(controller.listConflicts("document")[0]?.reason).toBe("Conflict on doc");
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

  test("covers opt-out store persistence flags, orphan object_blob/attachment_meta, outbox ops & unknown custom fallback", async () => {
    const replicaStore = new MemoryReplicaStore("ns_extra");
    const sink = new RecordingInvalidationSink();
    const controller = new ObjectReplicaController({ replicaStore, invalidationSink: sink });

    // applyToStore: false, persistToStore: false with explicit canonicalEntity, deleteFromStore: false
    await controller.optimisticCreate({
      entityType: "task",
      clientEntityId: "cli_t1",
      data: { title: "Local task" },
      applyToStore: false,
    });
    expect(await replicaStore.getEntity("task", "cli_t1")).toBeNull();

    // Unpushed optimistic item stays in pendingOverlays across empty outbox sync
    controller.syncFromOutboxState([]);
    expect(controller.getPendingOverlay("task", "cli_t1")).toEqual({ title: "Local task" });

    const canonicalTask: StoredSyncEntity<{ readonly title: string }> = {
      key: "task:tsk_canon",
      entityType: "task",
      entityId: "tsk_canon",
      spaceId: "spc_1" as SpaceId,
      scopeRootType: null,
      scopeRootId: null,
      syncSeq: 99,
      version: 2,
      updatedAt: "2026-01-01T00:00:00.000Z",
      data: { title: "Canonical task" },
    };
    await controller.settleCanonicalId({
      entityType: "task",
      clientEntityId: "cli_t1",
      canonicalEntityId: "tsk_canon",
      canonicalEntity: canonicalTask,
      persistToStore: false,
    });
    expect(controller.getPendingOverlay("task", "tsk_canon")).toBeNull();
    expect(await replicaStore.getEntity("task", "tsk_canon")).toBeNull();

    await controller.optimisticCreate({
      entityType: "task",
      clientEntityId: "cli_t2",
      data: { title: "Keep in store" },
    });
    await controller.rollbackOptimistic("task", "cli_t2", { deleteFromStore: false });
    expect(await replicaStore.getEntity("task", "cli_t2")).not.toBeNull();

    // All Sync V3 mutation families in syncFromOutboxState + non-pending status skipped
    const ops: OutboxMutationRecord[] = [
      {
        mutationId: "mo1",
        clientId: "c1",
        clientSeq: 1,
        partitionKey: "p1",
        dependsOn: [],
        status: "in_flight",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        op: {
          op: "object.lifecycle",
          entityType: "task",
          entityId: "tsk_canon" as TaskId,
          transition: "archive",
        },
      },
      {
        mutationId: "mo2",
        clientId: "c1",
        clientSeq: 2,
        partitionKey: "p1",
        dependsOn: [],
        status: "blocked_by_dependency",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        op: {
          op: "relation.mutate",
          relation: "object_blob",
          action: "bind",
          entityId: "eat_1" as EntityAttachmentId,
          blobId: "att_5" as AttachmentId,
          targetType: "document",
          targetId: "doc_1",
          role: "attachment",
        },
      },
      {
        mutationId: "mo3",
        clientId: "c1",
        clientSeq: 3,
        partitionKey: "p1",
        dependsOn: [],
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        op: {
          op: "prose.patch",
          documentId: "doc_prose" as DocumentId,
          baseVersion: 1,
          baseContentSha256: "a".repeat(64),
          referencedAttachmentIds: [],
          contentBlobSha256: "b".repeat(64),
        },
      },
      {
        mutationId: "mo4",
        clientId: "c1",
        clientSeq: 4,
        partitionKey: "p1",
        dependsOn: [],
        status: "applied" as OutboxMutationRecord["status"],
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        op: {
          op: "object.upsert",
          entityType: "project",
          entityId: "prj_applied" as ProjectId,
          payload: { spaceId: "spc_1" as SpaceId, name: "Applied should not overlay" },
        },
      },
    ];
    controller.syncFromOutboxState(ops);
    expect(controller.getPendingOverlay("task", "tsk_canon")).toEqual({ lifecycle: "archive" });
    expect(controller.getPendingOverlay("object_blob", "eat_1")?.blobId).toBe("att_5");
    expect(controller.getPendingOverlay("document", "doc_prose")).toEqual({});
    expect(controller.getPendingOverlay("project", "prj_applied")).toBeNull();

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

  test("[P0-4] getSnapshot returns referentially stable Object.is cache until state changes", () => {
    const controller = new ObjectReplicaController();
    const s0 = controller.getSnapshot();
    const s1 = controller.getSnapshot();
    expect(Object.is(s0, s1)).toBe(true);

    controller.applyPendingOverlay("document", "doc_snap_1", { title: "Updated" });
    const s2 = controller.getSnapshot();
    expect(Object.is(s1, s2)).toBe(false);
    expect(s2.pendingOverlayCount).toBe(1);
    const s3 = controller.getSnapshot();
    expect(Object.is(s2, s3)).toBe(true);

    controller.clearPendingOverlay("document", "doc_snap_1");
    const s4 = controller.getSnapshot();
    expect(Object.is(s3, s4)).toBe(false);
    expect(s4.pendingOverlayCount).toBe(0);
    expect(Object.is(s4, controller.getSnapshot())).toBe(true);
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

  test("[P1-6] syncFromOutboxState drops stale aliased clientKey overlays and reset invalidates business prefixes", async () => {
    const sink = new RecordingInvalidationSink();
    const controller = new ObjectReplicaController({ invalidationSink: sink });

    // Case A: alias lands before settleCanonicalId and no pending mutation remains
    await controller.optimisticCreate({
      entityType: "document",
      clientEntityId: "tmp_alias_early",
      data: { title: "Temp Create" },
    });
    expect(controller.getSnapshot().pendingOverlayCount).toBe(1);

    controller.syncFromOutboxState(
      [],
      [],
      [{ entityType: "document", clientEntityId: "tmp_alias_early", canonicalEntityId: "doc_real_early" }],
    );
    expect(controller.getSnapshot().pendingOverlayCount).toBe(0);
    expect(controller.getPendingOverlay("document", "tmp_alias_early")).toBeNull();
    expect(controller.getPendingOverlay("document", "doc_real_early")).toBeNull();
    expect(controller.getSnapshot().optimisticIds).toEqual([]);

    // Case B: alias lands before settleCanonicalId WITH an active pending mutation on clientEntityId
    await controller.optimisticCreate({
      entityType: "document",
      clientEntityId: "tmp_alias_active",
      data: { title: "Original Temp" },
    });
    controller.syncFromOutboxState(
      [
        {
          mutationId: "mut_pending_alias",
          clientId: "c1",
          clientSeq: 10,
          partitionKey: "p1",
          dependsOn: [],
          status: "pending",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: "tmp_alias_active" as DocumentId,
            patch: { title: "Patched Over Alias" },
          },
        },
      ],
      [],
      [{ entityType: "document", clientEntityId: "tmp_alias_active", canonicalEntityId: "doc_real_active" }],
    );
    expect(controller.getSnapshot().pendingOverlayCount).toBe(1);
    expect(controller.getSnapshot().optimisticIds).toContain("document:tmp_alias_active");
    expect(controller.getPendingOverlay("document", "doc_real_active")).toEqual({
      title: "Patched Over Alias",
    });

    // Reset invalidations via handleReplicaChange({ reset: true }) & handleSyncEngineState transitions
    sink.clear();
    controller.handleReplicaChange({ reset: true, reason: "replica_reset" });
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
      expect(sink.hasKey(key)).toBe(true);
    }

    sink.clear();
    controller.handleSyncEngineState(
      makeSyncState({ phase: "bootstrapping", lastSeq: 12, bootstrapComplete: true }),
      makeSyncState({ phase: "bootstrapping", lastSeq: 12, bootstrapComplete: true }),
    );
    controller.handleSyncEngineState(makeSyncState({ phase: "idle", lastSeq: 12, bootstrapComplete: true }));
    expect(sink.hasKey(inkadeQueryKeys.documentsPrefix())).toBe(true);
    expect(sink.hasKey(queryCollectionKey("custom-object"))).toBe(true);

    sink.clear();
    controller.handleSyncEngineState(makeSyncState({ phase: "idle", lastSeq: 2, bootstrapComplete: true }));
    expect(sink.hasKey(inkadeQueryKeys.tasksPrefix())).toBe(true);
    expect(sink.hasKey(inkadeQueryKeys.projectsPrefix())).toBe(true);
  });
});
