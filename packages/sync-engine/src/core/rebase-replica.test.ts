import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentAssetId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityTagId,
  asLinkId,
  asObjectId,
  asOutlineNodeId,
  asPdfAnnotationId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskId,
  type SyncMutationOp,
} from "@inkade/core";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import type { StoredSyncEntity } from "../types/index.ts";
import {
  applySettledBatchToReplica,
  applySettledEntityToReplica,
  isDeleteSyncMutationOp,
  pruneDiscardedDailyAppendOptimistic,
  pruneDiscardedNonDailyOptimistic,
  resolveOutlineNodeDocumentId,
  resolveScopeRootForRecord,
} from "./rebase-replica.ts";
import { UnknownSyncEntityTypeError } from "./engine-helpers.ts";

const NOW = "2026-12-01T00:00:00.000Z";
const docId = asDocumentId("doc_rebase_1");
const spaceId = asSpaceId("spc_rebase_1");
const assetId = asDocumentAssetId("ast_rebase_1");
const annotationOne = asPdfAnnotationId("ann_rebase_1");
const annotationTwo = asPdfAnnotationId("ann_rebase_2");

function stored(
  entityType: StoredSyncEntity["entityType"],
  entityId: string,
  data: unknown,
  options: {
    readonly version?: number | null;
    readonly syncSeq?: number;
    readonly spaceId?: StoredSyncEntity["spaceId"];
    readonly scopeRootType?: StoredSyncEntity["scopeRootType"];
    readonly scopeRootId?: string | null;
  } = {},
): StoredSyncEntity {
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId: options.spaceId ?? spaceId,
    scopeRootType: options.scopeRootType ?? null,
    scopeRootId: options.scopeRootId ?? null,
    syncSeq: options.syncSeq ?? 1,
    version: options.version ?? 1,
    updatedAt: NOW,
    data,
  };
}

function annotation(id: string, asset: string) {
  return {
    id,
    assetId: asset,
    page: 1,
    rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
    quote: "quote",
    color: "amber",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe("rebase-replica", () => {
  test("classifies delete mutations across lifecycle and relation actions", () => {
    const lifecycle = (transition: "trash" | "restore" | "delete" | "hard_delete"): SyncMutationOp => ({
      op: "object.lifecycle",
      entityType: "document",
      entityId: docId,
      transition,
    });
    expect(isDeleteSyncMutationOp(lifecycle("trash"))).toBe(true);
    expect(isDeleteSyncMutationOp(lifecycle("delete"))).toBe(true);
    expect(isDeleteSyncMutationOp(lifecycle("hard_delete"))).toBe(true);
    expect(isDeleteSyncMutationOp(lifecycle("restore"))).toBe(false);

    const linkDelete: SyncMutationOp = {
      op: "relation.mutate",
      relation: "entity_link",
      action: "delete",
      entityId: asLinkId("lnk_rebase_1"),
    };
    expect(isDeleteSyncMutationOp(linkDelete)).toBe(true);
    const tagDetach: SyncMutationOp = {
      op: "relation.mutate",
      relation: "entity_tag",
      action: "detach",
      entityId: asEntityTagId("etg_rebase_1"),
      targetType: "document",
      targetId: docId,
      tagKey: "tag",
    };
    expect(isDeleteSyncMutationOp(tagDetach)).toBe(true);
    const blobUnbind: SyncMutationOp = {
      op: "relation.mutate",
      relation: "object_blob",
      action: "unbind",
      entityId: asEntityAttachmentId("eat_rebase_1"),
      blobId: asAttachmentId("att_rebase_1"),
      targetType: "document",
      targetId: docId,
    };
    expect(isDeleteSyncMutationOp(blobUnbind)).toBe(true);
    const blobBind: SyncMutationOp = {
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      entityId: asEntityAttachmentId("eat_rebase_1"),
      blobId: asAttachmentId("att_rebase_1"),
      targetType: "document",
      targetId: docId,
      role: "inline",
    };
    expect(isDeleteSyncMutationOp(blobBind)).toBe(false);
    const commentUpdate: SyncMutationOp = {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "update",
      entityId: asEntityCommentId("cmt_rebase_1"),
      patch: { bodyMarkdown: "updated" },
    };
    expect(isDeleteSyncMutationOp(commentUpdate)).toBe(false);
    expect(
      isDeleteSyncMutationOp({
        op: "object.patch",
        entityType: "document",
        entityId: docId,
        patch: { title: "x" },
      }),
    ).toBe(false);
  });

  test("resolves fixed, polymorphic, nested target, custom, and fallback scope roots", () => {
    expect(
      resolveScopeRootForRecord("document", docId, {}),
    ).toEqual({ scopeRootType: "document", scopeRootId: docId });
    expect(
      resolveScopeRootForRecord("custom:asset", "obj_rebase_1", {}),
    ).toEqual({ scopeRootType: "custom:asset", scopeRootId: "obj_rebase_1" });
    expect(
      resolveScopeRootForRecord("document_asset", "ast_1", {
        companionDocumentId: docId,
        spaceId,
      }),
    ).toEqual({ scopeRootType: "document", scopeRootId: docId });
    expect(
      resolveScopeRootForRecord("document_asset", "ast_1", { spaceId }),
    ).toEqual({ scopeRootType: "space", scopeRootId: spaceId });
    expect(
      resolveScopeRootForRecord("outline_node", "nod_1", { documentId: docId }),
    ).toEqual({ scopeRootType: "document", scopeRootId: docId });
    expect(
      resolveScopeRootForRecord("document_artifact", "art_1", { documentId: docId }),
    ).toEqual({ scopeRootType: "document", scopeRootId: docId });
    expect(
      resolveScopeRootForRecord("project_milestone", "mls_1", {
        projectId: asProjectId("prj_rebase_1"),
      }),
    ).toEqual({ scopeRootType: "project", scopeRootId: "prj_rebase_1" });
    expect(
      resolveScopeRootForRecord("task_reminder", "rem_1", {
        taskId: asTaskId("tsk_rebase_1"),
      }),
    ).toEqual({ scopeRootType: "task", scopeRootId: "tsk_rebase_1" });
    expect(
      resolveScopeRootForRecord("focus_session", "foc_1", { taskId: "tsk_rebase_1" }),
    ).toEqual({ scopeRootType: "task", scopeRootId: "tsk_rebase_1" });

    expect(
      resolveScopeRootForRecord("workflow_state", "wst_1", {
        scopeType: "space",
        scopeId: spaceId,
      }),
    ).toEqual({ scopeRootType: "space", scopeRootId: spaceId });
    expect(
      resolveScopeRootForRecord("entity_property_schema", "eps_1", {
        scopeType: "project",
        scopeId: "prj_rebase_1",
      }),
    ).toEqual({ scopeRootType: "project", scopeRootId: "prj_rebase_1" });
    expect(
      resolveScopeRootForRecord("entity_comment", "cmt_1", {
        target: { targetType: "document", targetId: docId },
      }),
    ).toEqual({ scopeRootType: "document", scopeRootId: docId });
    expect(
      resolveScopeRootForRecord("thread_binding", "bnd_1", {
        target: { targetType: "task", targetId: "tsk_rebase_1" },
      }),
    ).toEqual({ scopeRootType: "task", scopeRootId: "tsk_rebase_1" });
    expect(
      resolveScopeRootForRecord("entity_tag", "etg_1", {
        entityType: "document",
        entityId: docId,
      }),
    ).toEqual({ scopeRootType: "document", scopeRootId: docId });
    expect(
      resolveScopeRootForRecord("entity_link", "lnk_1", {
        srcType: "document",
        srcId: docId,
      }),
    ).toEqual({ scopeRootType: "document", scopeRootId: docId });
    expect(
      resolveScopeRootForRecord("object_blob", "eat_1", {
        objectType: "task",
        objectId: "tsk_rebase_1",
      }),
    ).toEqual({ scopeRootType: "task", scopeRootId: "tsk_rebase_1" });
    expect(
      resolveScopeRootForRecord("object_blob", "eat_1", {
        targetType: "document",
        targetId: docId,
      }),
    ).toEqual({ scopeRootType: "document", scopeRootId: docId });
    expect(
      resolveScopeRootForRecord("entity_comment", "cmt_1", {
        target: { targetType: "not_known", targetId: docId },
        targetType: "document",
        targetId: docId,
      }),
    ).toEqual({ scopeRootType: null, scopeRootId: docId });
    expect(
      resolveScopeRootForRecord(
        "workspace_tag",
        "tag_1",
        {},
        { scopeRootType: "space", scopeRootId: spaceId },
      ),
    ).toEqual({ scopeRootType: "space", scopeRootId: spaceId });
    expect(
      resolveScopeRootForRecord("workspace_tag", "tag_1", {}, { scopeRootType: null, scopeRootId: null }),
    ).toEqual({ scopeRootType: "workspace_tag", scopeRootId: "tag_1" });
  });

  test("applies document asset annotation upserts and delete-annotation lifecycle results without deleting the asset", async () => {
    const store = new MemoryReplicaStore("rebase_annotations");
    const existingOne = annotation(annotationOne, assetId);
    const existingTwo = annotation(annotationTwo, assetId);
    await store.applyEntriesMonotonic([
      stored("document_asset", assetId, {
        id: assetId,
        annotations: [existingOne, existingTwo],
        updatedAt: NOW,
      }),
    ]);

    const updatedOne = { ...existingOne, quote: "updated quote" };
    const upsertResult = await applySettledEntityToReplica(
      store,
      {
        op: "object.upsert",
        entityType: "document_asset",
        entityId: assetId,
        payload: {
          annotationId: annotationOne,
          documentId: docId,
          page: 1,
          rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
          quote: "updated quote",
        },
      },
      {
        mutationId: "mut_ann_upsert",
        status: "applied",
        entityType: "document_asset",
        entityId: assetId,
        syncSeq: 2,
        entity: updatedOne,
      },
      NOW,
    );
    expect(upsertResult).toEqual({});
    const afterUpsert = await store.getEntity<{ readonly annotations: readonly { readonly quote: string }[] }>(
      "document_asset",
      assetId,
    );
    expect(afterUpsert?.data.annotations.map((item) => item.quote)).toEqual(["updated quote", "quote"]);

    const insertedThree = annotation("ann_rebase_3", assetId);
    await applySettledEntityToReplica(
      store,
      {
        op: "object.upsert",
        entityType: "document_asset",
        entityId: assetId,
        payload: {
          annotationId: asPdfAnnotationId("ann_rebase_3"),
          documentId: docId,
          page: 1,
          rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
          quote: "quote",
        },
      },
      {
        mutationId: "mut_ann_insert",
        status: "applied",
        entityType: "document_asset",
        entityId: assetId,
        syncSeq: 3,
        entity: insertedThree,
      },
      NOW,
    );
    const afterInsert = await store.getEntity<{ readonly annotations: readonly { readonly id: string }[] }>(
      "document_asset",
      assetId,
    );
    expect(afterInsert?.data.annotations.map((item) => item.id)).toEqual([
      annotationOne,
      annotationTwo,
      "ann_rebase_3",
    ]);

    const deleteResult = await applySettledEntityToReplica(
      store,
      {
        op: "object.lifecycle",
        entityType: "document_asset",
        entityId: assetId,
        transition: "delete",
        transitionParams: { annotationId: annotationOne, documentId: docId },
      },
      {
        mutationId: "mut_ann_delete",
        status: "applied",
        entityType: "document_asset",
        entityId: assetId,
        syncSeq: 4,
      },
      NOW,
    );
    expect(deleteResult).toEqual({});
    const afterDelete = await store.getEntity<{ readonly annotations: readonly { readonly id: string }[] }>(
      "document_asset",
      assetId,
    );
    expect(afterDelete?.data.annotations.map((item) => item.id)).toEqual([annotationTwo, "ann_rebase_3"]);

    const handleMissingAsset = await applySettledEntityToReplica(
      new MemoryReplicaStore("rebase_annotations_missing"),
      {
        op: "object.upsert",
        entityType: "document_asset",
        entityId: assetId,
        payload: {
          annotationId: annotationOne,
          documentId: docId,
          page: 1,
          rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
          quote: "quote",
        },
      },
      {
        mutationId: "mut_ann_missing_asset",
        status: "applied",
        entityType: "document_asset",
        entityId: assetId,
        syncSeq: 5,
        entity: { ...annotation(annotationOne, assetId), storageKey: "asset.pdf" },
      },
      NOW,
    );
    expect(handleMissingAsset).toEqual({});
  });

  test("settles replica puts, stale skips, redirects, deletions, trashed documents, and unknown entity types", async () => {
    const store = new MemoryReplicaStore("rebase_puts");
    const putResult = await applySettledEntityToReplica(
      store,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: {
          spaceId,
          kind: "article",
          title: "Settled",
          contentMarkdown: "body",
        },
      },
      {
        mutationId: "mut_put_1",
        status: "applied",
        entityType: "document",
        entityId: docId,
        syncSeq: 2,
        newVersion: 1,
        entity: { id: docId, spaceId, contentMarkdown: "body", title: "Settled", updatedAt: NOW },
      },
      NOW,
    );
    expect(putResult.searchUpsertDoc).toMatchObject({ id: docId, title: "Settled", version: 1 });
    const applied = await store.getEntity<{ readonly title: string }>("document", docId);
    expect(applied?.data.title).toBe("Settled");

    const assignedOnly = await applySettledEntityToReplica(
      store,
      {
        op: "object.upsert",
        entityType: "custom:asset",
        entityId: asObjectId("obj_assigned_1"),
        payload: { title: "Assigned" },
      },
      {
        mutationId: "mut_put_2",
        status: "applied",
        entityType: "custom:asset",
        entityId: "obj_assigned_1",
        syncSeq: 3,
        assignedFields: { title: "Server Assigned", version: 2 },
      },
      NOW,
    );
    expect(assignedOnly.searchUpsertDoc).toBeUndefined();
    const assignedEntity = await store.getEntity<{ readonly title: string; readonly version: number }>(
      "custom:asset",
      "obj_assigned_1",
    );
    expect(assignedEntity?.data).toMatchObject({ id: "obj_assigned_1", title: "Server Assigned", version: 2 });

    const emptyResult = await applySettledEntityToReplica(
      store,
      {
        op: "object.upsert",
        entityType: "custom:asset",
        entityId: asObjectId("obj_empty_1"),
        payload: { title: "Empty" },
      },
      {
        mutationId: "mut_put_empty",
        status: "applied",
        entityType: "custom:asset",
        entityId: "obj_empty_1",
        syncSeq: 4,
      },
      NOW,
    );
    expect(emptyResult).toEqual({});
    expect(await store.getEntity("custom:asset", "obj_empty_1")).toBeNull();

    await store.applyEntriesMonotonic([
      stored("document", docId, { id: docId, title: "Newer", version: 5 }, { version: 5, syncSeq: 10 }),
    ]);
    const staleResult = await applySettledEntityToReplica(
      store,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: { spaceId, kind: "article", title: "Stale", contentMarkdown: "" },
      },
      {
        mutationId: "mut_stale",
        status: "applied",
        entityType: "document",
        entityId: docId,
        syncSeq: 3,
        newVersion: 1,
        entity: { id: docId, title: "Stale", version: 1, updatedAt: NOW },
      },
      NOW,
    );
    expect(staleResult.searchUpsertDoc).toBeUndefined();
    expect((await store.getEntity<{ readonly title: string }>("document", docId))?.data.title).toBe("Newer");

    const redirectedTarget = asDocumentId("doc_redirect_canonical");
    await applySettledEntityToReplica(
      store,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: { spaceId, kind: "article", title: "Redirect", contentMarkdown: "" },
      },
      {
        mutationId: "mut_redirect",
        status: "redirected",
        entityType: "document",
        entityId: docId,
        canonicalEntityId: redirectedTarget,
        syncSeq: 20,
        newVersion: 2,
        entity: { id: redirectedTarget, title: "Redirected", version: 2, updatedAt: NOW },
      },
      NOW,
    );
    expect(await store.getEntity("document", docId)).toBeNull();
    expect((await store.getEntity<{ readonly title: string }>("document", redirectedTarget))?.data.title).toBe(
      "Redirected",
    );

    const deleteResult = await applySettledEntityToReplica(
      store,
      {
        op: "object.lifecycle",
        entityType: "document",
        entityId: redirectedTarget,
        transition: "delete",
      },
      {
        mutationId: "mut_delete",
        status: "applied",
        entityType: "document",
        entityId: redirectedTarget,
        syncSeq: 21,
      },
      NOW,
    );
    expect(deleteResult.searchDeleteDocId).toBe(redirectedTarget);
    expect(await store.getEntity("document", redirectedTarget)).toBeNull();

    const customDelete = await applySettledEntityToReplica(
      store,
      {
        op: "object.lifecycle",
        entityType: "custom:asset",
        entityId: asObjectId("obj_assigned_1"),
        transition: "delete",
      },
      {
        mutationId: "mut_delete_custom",
        status: "applied",
        entityType: "custom:asset",
        entityId: "obj_assigned_1",
        syncSeq: 22,
      },
      NOW,
    );
    expect(customDelete).toEqual({});
    expect(await store.getEntity("custom:asset", "obj_assigned_1")).toBeNull();

    const trashedDocId = asDocumentId("doc_trashed_settlement");
    const trashedResult = await applySettledEntityToReplica(
      store,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: trashedDocId,
        payload: { spaceId, kind: "article", title: "Trashed", contentMarkdown: "" },
      },
      {
        mutationId: "mut_trashed",
        status: "applied",
        entityType: "document",
        entityId: trashedDocId,
        syncSeq: 23,
        newVersion: 1,
        entity: { id: trashedDocId, title: "Trashed", trashedAt: NOW, updatedAt: NOW },
      },
      NOW,
    );
    expect(trashedResult.searchDeleteDocId).toBe(trashedDocId);
    expect(await store.getEntity("document", trashedDocId)).toBeNull();

    let unknownError: unknown;
    try {
      await applySettledEntityToReplica(
        store,
        {
          op: "object.upsert",
          entityType: "document",
          entityId: trashedDocId,
          payload: { spaceId, kind: "article", title: "Unknown", contentMarkdown: "" },
        },
        {
          mutationId: "mut_unknown",
          status: "applied",
          entityType: "custom:BAD",
          entityId: trashedDocId,
        },
        NOW,
      );
    } catch (error) {
      unknownError = error;
    }
    expect(unknownError).toBeInstanceOf(UnknownSyncEntityTypeError);

    const textStore = new MemoryReplicaStore("rebase_document_put");
    const textResult = await applySettledEntityToReplica(
      textStore,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: { spaceId, kind: "article", title: "Text", contentMarkdown: "" },
      },
      {
        mutationId: "mut_text",
        status: "applied",
        entityType: "document",
        entityId: docId,
        syncSeq: 24,
        newVersion: 2,
        entity: { id: docId, title: "Text", updatedAt: "2026-12-02T00:00:00.000Z" },
      },
      NOW,
    );
    expect(textResult.searchUpsertDoc).toMatchObject({
      title: "Text",
      updatedAt: "2026-12-02T00:00:00.000Z",
      version: 2,
    });
    expect(textResult.searchUpsertDoc?.spaceId).toBeUndefined();
  });

  test("resolves outline document IDs, prunes optimistic creates, and handles batch redirects/errors", async () => {
    expect(resolveOutlineNodeDocumentId("document", docId, null)).toBe(docId);
    expect(resolveOutlineNodeDocumentId("space", spaceId, { documentId: docId })).toBe(docId);
    expect(resolveOutlineNodeDocumentId("space", spaceId, null)).toBeNull();

    const pruneStore = new MemoryReplicaStore("rebase_prune_opts");
    const newDoc = asDocumentId("doc_prune_1");
    const newSpace = asSpaceId("spc_prune_1");
    const newMilestone = asProjectMilestoneId("mls_prune_1");
    const newNode = asOutlineNodeId("nod_prune_1");
    const newComment = asEntityCommentId("cmt_prune_1");
    const newTag = asEntityTagId("etg_prune_1");
    await pruneStore.applyEntriesMonotonic([
      stored("document", newDoc, { id: newDoc, title: "Opt Doc" }, { syncSeq: 0 }),
      stored("space", newSpace, { id: newSpace, name: "Opt Space" }, { syncSeq: 0, spaceId: newSpace }),
      stored("project_milestone", newMilestone, { id: newMilestone, name: "Opt Mls" }, { syncSeq: 0 }),
      stored("outline_node", newNode, { id: newNode, documentId: docId }, { syncSeq: 0 }),
      stored("entity_comment", newComment, { id: newComment }, { syncSeq: 0 }),
      stored("entity_tag", newTag, { id: newTag }, { syncSeq: 0 }),
    ]);

    expect(await pruneDiscardedNonDailyOptimistic(pruneStore, {
      op: "object.upsert", entityType: "document", entityId: newDoc,
      payload: { spaceId, kind: "article", title: "Opt Doc", contentMarkdown: "" },
    })).toEqual({ pruned: true, deletedDocId: newDoc });
    expect(await pruneDiscardedNonDailyOptimistic(pruneStore, {
      op: "object.upsert", entityType: "space", entityId: newSpace,
      payload: { name: "Opt Space", slug: "opt-space" },
    })).toEqual({ pruned: true });
    expect(await pruneDiscardedNonDailyOptimistic(pruneStore, {
      op: "object.upsert", entityType: "project_milestone", entityId: newMilestone,
      payload: { projectId: asProjectId("prj_rebase_1"), name: "Opt Mls" },
    })).toEqual({ pruned: true });
    expect(await pruneDiscardedNonDailyOptimistic(pruneStore, {
      op: "outline.batch", entityId: docId,
      operations: [{ op: "create", id: newNode, parentNodeId: null, orderKey: "a0", contentMarkdown: "x" }],
    })).toEqual({ pruned: true });
    expect(await pruneDiscardedNonDailyOptimistic(pruneStore, {
      op: "relation.mutate", relation: "entity_comment", action: "create",
      entityId: newComment, targetType: "document", targetId: docId, spaceId,
      input: { targetType: "document", targetId: docId, anchorKind: "entity", bodyMarkdown: "x" },
    })).toEqual({ pruned: true });
    expect(await pruneDiscardedNonDailyOptimistic(pruneStore, {
      op: "relation.mutate", relation: "entity_tag", action: "attach",
      entityId: newTag, targetType: "document", targetId: docId, spaceId, tagKey: "k",
    })).toEqual({ pruned: true });
    expect(await pruneStore.getEntity("document", newDoc)).toBeNull();
    expect(await pruneStore.getEntity("space", newSpace)).toBeNull();
    expect(await pruneStore.getEntity("project_milestone", newMilestone)).toBeNull();
    expect(await pruneStore.getEntity("outline_node", newNode)).toBeNull();
    expect(await pruneStore.getEntity("entity_comment", newComment)).toBeNull();
    expect(await pruneStore.getEntity("entity_tag", newTag)).toBeNull();

    const batchStore = new MemoryReplicaStore("rebase_batch_opts");
    const tempDocId = asDocumentId("doc_batch_temp");
    const canonDocId = asDocumentId("doc_batch_canon");
    await batchStore.applyEntriesMonotonic([
      stored("document", tempDocId, { id: tempDocId, title: "Temp", dailyDate: "2026-12-01" }, { syncSeq: 0, version: 1 }),
    ]);
    await applySettledBatchToReplica(batchStore, [{
      mutationId: "mut_batch_redir",
      op: { op: "object.upsert", entityType: "document", entityId: tempDocId, payload: { spaceId, kind: "outline", title: "Temp", contentMarkdown: "" } },
      result: {
        mutationId: "mut_batch_redir",
        status: "redirected",
        entityType: "document",
        entityId: tempDocId,
        canonicalEntityId: canonDocId,
        syncSeq: 5,
        newVersion: 2,
        assignedFields: { title: "Canon Daily", dailyDate: "2026-12-01" },
      },
    }], NOW);
    expect(await batchStore.getEntity("document", tempDocId)).toBeNull();
    expect((await batchStore.getEntity<{ readonly title: string }>("document", canonDocId))?.data.title).toBe("Canon Daily");

    let batchErr: unknown;
    try {
      await applySettledBatchToReplica(batchStore, [{
        mutationId: "mut_batch_bad",
        op: { op: "object.upsert", entityType: "document", entityId: docId, payload: { spaceId, kind: "article", title: "x", contentMarkdown: "" } },
        result: { mutationId: "mut_batch_bad", status: "applied", entityType: "custom:BAD", entityId: docId },
      }], NOW);
    } catch (err) {
      batchErr = err;
    }
    expect(batchErr).toBeInstanceOf(UnknownSyncEntityTypeError);

    // Omitting result.entityType must infer from op without throwing UnknownSyncEntityTypeError
    const inferredDoc = asDocumentId("doc_batch_inferred");
    await applySettledBatchToReplica(batchStore, [{
      mutationId: "mut_batch_infer",
      op: { op: "object.upsert", entityType: "document", entityId: inferredDoc, payload: { spaceId, kind: "article", title: "Inferred", contentMarkdown: "" } },
      result: { mutationId: "mut_batch_infer", status: "applied", entityId: inferredDoc, syncSeq: 6, newVersion: 1, entity: { id: inferredDoc, title: "Inferred", updatedAt: NOW } },
    }], NOW);
    expect((await batchStore.getEntity<{ readonly title: string }>("document", inferredDoc))?.data.title).toBe("Inferred");

    // Non-document carrying dailyDate must not evict an optimistic daily document placeholder
    const placeholderDaily = asDocumentId("doc_daily_keep");
    await batchStore.applyEntriesMonotonic([
      stored("document", placeholderDaily, { id: placeholderDaily, kind: "outline", dailyDate: "2026-12-09", title: "Keep" }, { syncSeq: 0, version: 1 }),
    ]);
    await applySettledBatchToReplica(batchStore, [{
      mutationId: "mut_custom_daily_field",
      op: { op: "object.upsert", entityType: "custom:asset", entityId: asObjectId("obj_daily_1"), payload: { title: "Asset" } },
      result: { mutationId: "mut_custom_daily_field", status: "applied", entityType: "custom:asset", entityId: "obj_daily_1", syncSeq: 7, entity: { id: "obj_daily_1", dailyDate: "2026-12-09", updatedAt: NOW } },
    }], NOW);
    expect(await batchStore.getEntity("document", placeholderDaily)).not.toBeNull();

    // Redirect single entity inherits spaceId from existingOptimistic when canonical is absent
    const optSpace = asSpaceId("spc_opt_redir");
    const optDoc = asDocumentId("doc_opt_redir");
    const targetDoc = asDocumentId("doc_target_redir");
    const redirStore = new MemoryReplicaStore("rebase_opt_redir");
    await redirStore.applyEntriesMonotonic([
      stored("document", optDoc, { id: optDoc, spaceId: optSpace, title: "Opt" }, { syncSeq: 0, version: 1, spaceId: optSpace }),
    ]);
    await applySettledEntityToReplica(
      redirStore,
      { op: "object.upsert", entityType: "document", entityId: optDoc, payload: { spaceId: optSpace, kind: "article", title: "Opt", contentMarkdown: "" } },
      { mutationId: "mut_redir_opt", status: "redirected", entityType: "document", entityId: optDoc, canonicalEntityId: targetDoc, syncSeq: 8, newVersion: 1, assignedFields: { title: "Canonical" } },
      NOW,
    );
    expect((await redirStore.getEntity("document", targetDoc))?.spaceId).toBe(optSpace);

    // pruneDiscardedDailyAppendOptimistic only removes syncSeq === 0 placeholders (never confirmed docs)
    const dailyStore = new MemoryReplicaStore("rebase_daily_prune");
    const confirmedDaily = asDocumentId("doc_daily_confirmed");
    const ghostDaily = asDocumentId("doc_daily_ghost");
    const ghostNode = asOutlineNodeId("nod_daily_ghost");
    await dailyStore.applyEntriesMonotonic([
      stored("document", confirmedDaily, { id: confirmedDaily, kind: "outline", dailyDate: "2026-12-10", title: "Confirmed" }, { syncSeq: 5, version: 1 }),
      stored("document", ghostDaily, { id: ghostDaily, kind: "outline", dailyDate: "2026-12-10", title: "Ghost" }, { syncSeq: 0, version: 1 }),
      stored("outline_node", ghostNode, { id: ghostNode, documentId: ghostDaily }, { syncSeq: 0, scopeRootType: "document", scopeRootId: ghostDaily }),
    ]);
    const dailyPruned = await pruneDiscardedDailyAppendOptimistic(dailyStore, {
      op: "daily.append",
      entityId: ghostDaily,
      nodeId: ghostNode,
      date: "2026-12-10",
      input: { contentMarkdown: "temp" },
    });
    expect(dailyPruned).toEqual({ pruned: true, deletedDocIds: [ghostDaily] });
    expect(await dailyStore.getEntity("document", confirmedDaily)).not.toBeNull();
    expect(await dailyStore.getEntity("document", ghostDaily)).toBeNull();

    // applySettledBatchToReplica prefers rawEntity.id when canonicalEntityId is absent
    const rawIdDoc = asDocumentId("doc_batch_raw_id");
    await applySettledBatchToReplica(batchStore, [{
      mutationId: "mut_batch_raw_id",
      op: { op: "object.upsert", entityType: "document", entityId: docId, payload: { spaceId, kind: "article", title: "Temp", contentMarkdown: "" } },
      result: { mutationId: "mut_batch_raw_id", status: "applied", entityType: "document", syncSeq: 9, newVersion: 1, entity: { id: rawIdDoc, title: "Raw Id", updatedAt: NOW } },
    }], NOW);
    expect((await batchStore.getEntity<{ readonly title: string }>("document", rawIdDoc))?.data.title).toBe("Raw Id");

    // Document carrying dailyDate in a multi-item batch DOES evict optimistic placeholder sharing the same dailyDate
    const canonDailyDoc = asDocumentId("doc_daily_canon_evict");
    const siblingBatchDoc = asDocumentId("doc_daily_batch_sibling");
    await applySettledBatchToReplica(batchStore, [
      {
        mutationId: "mut_doc_daily_evict",
        op: { op: "object.upsert", entityType: "document", entityId: canonDailyDoc, payload: { spaceId, kind: "outline", title: "Canon", contentMarkdown: "" } },
        result: { mutationId: "mut_doc_daily_evict", status: "applied", entityType: "document", entityId: canonDailyDoc, syncSeq: 10, newVersion: 1, entity: { id: canonDailyDoc, kind: "outline", dailyDate: "2026-12-09", title: "Canon", updatedAt: NOW } },
      },
      {
        mutationId: "mut_doc_daily_sibling",
        op: { op: "object.upsert", entityType: "document", entityId: siblingBatchDoc, payload: { spaceId, kind: "article", title: "Sibling", contentMarkdown: "" } },
        result: { mutationId: "mut_doc_daily_sibling", status: "applied", entityType: "document", entityId: siblingBatchDoc, syncSeq: 11, newVersion: 1, entity: { id: siblingBatchDoc, kind: "article", title: "Sibling", updatedAt: NOW } },
      },
    ], NOW);
    expect(await batchStore.getEntity("document", placeholderDaily)).toBeNull();

    // Omitting result.entity with assignedFields must not dereference null rawEntity
    const assignedBatchDoc = asDocumentId("doc_batch_assigned_only");
    await applySettledBatchToReplica(batchStore, [{
      mutationId: "mut_batch_assigned_only",
      op: { op: "object.upsert", entityType: "document", entityId: assignedBatchDoc, payload: { spaceId, kind: "article", title: "A", contentMarkdown: "" } },
      result: { mutationId: "mut_batch_assigned_only", status: "applied", entityType: "document", entityId: assignedBatchDoc, syncSeq: 11, newVersion: 1, assignedFields: { title: "Assigned Only" } },
    }], NOW);
    expect((await batchStore.getEntity<{ readonly title: string }>("document", assignedBatchDoc))?.data.title).toBe("Assigned Only");
  });
});
