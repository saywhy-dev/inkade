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
  asPdfAnnotationId,
  asProjectId,
  asSpaceId,
  asTaskId,
  type SyncMutationOp,
} from "@inkade/core";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import type { StoredSyncEntity } from "../types/index.ts";
import {
  applySettledEntityToReplica,
  isDeleteSyncMutationOp,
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
});
