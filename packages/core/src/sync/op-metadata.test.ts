import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asObjectId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
} from "../ids.ts";
import {
  formatSyncMutationLabel,
  getSyncOpMetadata,
  resolveSyncOpMetadata,
  SYNC_CREATE_OP_BY_ENTITY,
  SYNC_OP_KINDS,
  SYNC_OP_METADATA,
  type SyncOpName,
} from "./index.ts";
import type { SyncMutationOp } from "../types/index.ts";

const EXPECTED_V3_OPS: readonly SyncOpName[] = [
  "object.upsert",
  "object.patch",
  "object.lifecycle",
  "relation.mutate",
  "prose.patch",
  "outline.batch",
  "daily.append",
];

describe("SYNC_OP_METADATA Sync V3 single source of truth", () => {
  test("covers every SyncMutationOp['op'] family exhaustively", () => {
    expect(SYNC_OP_KINDS).toHaveLength(7);
    expect(new Set(SYNC_OP_KINDS).size).toBe(7);
    expect([...SYNC_OP_KINDS].sort()).toEqual([...EXPECTED_V3_OPS].sort());
    expect(Object.keys(SYNC_OP_METADATA).sort()).toEqual([...SYNC_OP_KINDS].sort());
    expect(getSyncOpMetadata("object.upsert")).toBe(SYNC_OP_METADATA["object.upsert"]);
    expect(getSyncOpMetadata("prose.patch").canCreateOptimistically).toBe(false);
  });

  test("resolves tiers, serverGroups, partition prefixes, and optimistic prune rules across built-in and custom:* ops", () => {
    const objectTypeUpsert = resolveSyncOpMetadata({
      op: "object.upsert",
      entityType: "object_type",
      entityId: "custom:media_asset",
      payload: { name: "Media Asset", pluralName: "Media Assets" },
    });
    expect(objectTypeUpsert).toEqual({
      op: "object.upsert",
      entityType: "object_type",
      tier: 1,
      serverGroup: "workspace_root",
      clientRewriteGroup: "other_root",
      dependencyGroup: "collab_schema",
      staticPartitionKey: "topo:object_types",
      optimisticCreatePrune: true,
    });

    const taskCreate = resolveSyncOpMetadata({
      op: "object.upsert",
      entityType: "task",
      entityId: asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV"),
      payload: { spaceId: asSpaceId("spc_1"), title: "Ship V3" },
    });
    expect(taskCreate.tier).toBe(3);
    expect(taskCreate.serverGroup).toBe("work_item");
    expect(taskCreate.entityIdPartitionPrefix).toBe("tsk");
    expect(taskCreate.optimisticCreatePrune).toBe(true);

    const customUpsert = resolveSyncOpMetadata({
      op: "object.upsert",
      entityType: "custom:media_asset",
      entityId: asObjectId("obj_01ARZ3NDEKTSV4RRFFQ69G5FAV"),
      payload: { title: "Poster" },
    });
    expect(customUpsert).toEqual({
      op: "object.upsert",
      entityType: "custom:media_asset",
      tier: 4,
      serverGroup: "open_object",
      clientRewriteGroup: "other_root",
      dependencyGroup: "other",
      entityIdPartitionPrefix: "obj",
      optimisticCreatePrune: true,
    });

    const docUpsert = resolveSyncOpMetadata({
      op: "object.upsert",
      entityType: "document",
      entityId: asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FAV"),
      payload: { spaceId: asSpaceId("spc_1"), kind: "article", contentMarkdown: "hi" },
    });
    expect(docUpsert.tier).toBe(3);
    expect(docUpsert.optimisticCreatePrune).toBeUndefined();

    const prosePatch = resolveSyncOpMetadata({
      op: "prose.patch",
      documentId: asDocumentId("doc_1"),
      baseVersion: 1,
      baseContentSha256: "a".repeat(64),
      referencedAttachmentIds: [],
      contentMarkdown: "updated",
    });
    expect(prosePatch.entityType).toBe("document");
    expect(prosePatch.tier).toBe(4);
    expect(prosePatch.entityIdPartitionPrefix).toBe("doc");

    const bindBlob: SyncMutationOp = {
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      entityId: "eat_1" as never,
      blobId: "att_1" as never,
      targetType: "custom:media_asset",
      targetId: "obj_1",
      role: "primary",
    };
    const bindMeta = resolveSyncOpMetadata(bindBlob);
    expect(bindMeta.entityType).toBe("object_blob");
    expect(bindMeta.serverGroup).toBe("kernel");
    expect(bindMeta.dependencyGroup).toBe("collab_schema");
    expect(bindMeta.optimisticCreatePrune).toBe(true);

    const unbindBlob: SyncMutationOp = {
      op: "relation.mutate",
      relation: "object_blob",
      action: "unbind",
      entityId: "eat_1" as never,
      blobId: "att_1" as never,
      targetType: "document",
      targetId: "doc_1",
    };
    expect(resolveSyncOpMetadata(unbindBlob).optimisticCreatePrune).toBeUndefined();
  });

  test("SYNC_CREATE_OP_BY_ENTITY maps creatable entities to object.upsert or relation.mutate", () => {
    expect(SYNC_CREATE_OP_BY_ENTITY.object_type).toBe("object.upsert");
    expect(SYNC_CREATE_OP_BY_ENTITY.document).toBe("object.upsert");
    expect(SYNC_CREATE_OP_BY_ENTITY.task).toBe("object.upsert");
    expect(SYNC_CREATE_OP_BY_ENTITY.object_blob).toBe("relation.mutate");
    expect(SYNC_CREATE_OP_BY_ENTITY.thread_binding).toBe("relation.mutate");
  });

  test("formatSyncMutationLabel produces compact labels across all 7 Sync V4 op families", () => {
    expect(
      formatSyncMutationLabel({
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_1"),
        payload: { spaceId: asSpaceId("spc_1"), kind: "article", contentMarkdown: "hi" },
      }),
    ).toBe("object.upsert:document");
    expect(
      formatSyncMutationLabel({
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_1"),
        patch: { title: "Updated" },
      }),
    ).toBe("object.patch:task");
    expect(
      formatSyncMutationLabel({
        op: "object.lifecycle",
        entityType: "document",
        entityId: asDocumentId("doc_1"),
        transition: "trash",
      }),
    ).toBe("trash:document");
    expect(
      formatSyncMutationLabel({
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: asEntityAttachmentId("eat_1"),
        blobId: asAttachmentId("att_1"),
        targetType: "document",
        targetId: "doc_1",
        role: "primary",
      }),
    ).toBe("object_blob.bind");
    expect(
      formatSyncMutationLabel({
        op: "prose.patch",
        documentId: asDocumentId("doc_1"),
        baseVersion: 1,
        baseContentSha256: "a".repeat(64),
        referencedAttachmentIds: [],
        contentMarkdown: "body",
      }),
    ).toBe("prose.patch");
    expect(
      formatSyncMutationLabel({
        op: "outline.batch",
        entityId: asDocumentId("doc_1"),
        operations: [],
      }),
    ).toBe("outline.batch");
    expect(
      formatSyncMutationLabel({
        op: "daily.append",
        entityId: asDocumentId("doc_1"),
        date: "2026-12-22",
        nodeId: asOutlineNodeId("nod_1"),
        input: { contentMarkdown: "entry" },
      }),
    ).toBe("daily.append");
  });
});
