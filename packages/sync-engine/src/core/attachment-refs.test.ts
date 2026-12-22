import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asObjectId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  type SyncMutationOp,
} from "@inkade/core";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import type { OutboxMutationRecord, StoredSyncEntity } from "../types/index.ts";
import {
  collectAllReferencedAttachmentIds,
  collectReferencedAttachmentIdsForDocument,
  extractReferencedAttachmentIds,
} from "./attachment-refs.ts";

const docId = asDocumentId("doc_refs_main");
const otherDocId = asDocumentId("doc_refs_other");
const spaceId = asSpaceId("spc_refs_main");
const att = (suffix: string) => asAttachmentId(`att_ref_${suffix}`);
const attUrl = (id: ReturnType<typeof att>) => `/api/v1/attachments/${id}/download`;

function makeMutation(clientSeq: number, op: SyncMutationOp): OutboxMutationRecord {
  return {
    mutationId: `mut_refs_${clientSeq}`,
    clientId: "cli_refs",
    clientSeq,
    partitionKey: "refs",
    dependsOn: [],
    op,
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

function docEntityContent(id: ReturnType<typeof asDocumentId>, contentMarkdown: string): StoredSyncEntity {
  return {
    key: `document:${id}`,
    entityType: "document",
    entityId: id,
    spaceId,
    scopeRootType: "document",
    scopeRootId: id,
    syncSeq: 1,
    version: 1,
    updatedAt: "2026-12-01T00:00:00.000Z",
    data: { id, contentMarkdown },
  };
}

function outlineNodeEntity(
  id: string,
  documentId: ReturnType<typeof asDocumentId>,
  data: Record<string, unknown>,
): StoredSyncEntity {
  return {
    key: `outline_node:${id}`,
    entityType: "outline_node",
    entityId: id,
    spaceId,
    scopeRootType: "document",
    scopeRootId: documentId,
    syncSeq: 1,
    version: 1,
    updatedAt: "2026-12-01T00:00:00.000Z",
    data,
  };
}

function expectIds(actual: Set<ReturnType<typeof att>>, expected: readonly ReturnType<typeof att>[]): void {
  const normalize = (values: readonly ReturnType<typeof att>[]): string[] =>
    [...values].map(String).sort();
  expect(normalize([...actual])).toEqual(normalize(expected));
}

describe("attachment-refs", () => {
  test("extractReferencedAttachmentIds handles empty, absent, duplicated, overlong, and multiple URLs", () => {
    expect(extractReferencedAttachmentIds("")).toEqual([]);
    expect(extractReferencedAttachmentIds("plain markdown without links")).toEqual([]);
    const overlong = `/api/v1/attachments/att_${"a".repeat(200)}/download`;
    expect(extractReferencedAttachmentIds(overlong)).toEqual([]);
    const one = att("alpha");
    const two = att("beta");
    expect(
      new Set(extractReferencedAttachmentIds(`${attUrl(one)} ${attUrl(two)} ${attUrl(one)} ${overlong}`)),
    ).toEqual(new Set([one, two]));
  });

  test("collectReferencedAttachmentIdsForDocument scopes by document and ignores foreign target types", async () => {
    const store = new MemoryReplicaStore("refs_doc_scope");
    const replicaDocAtt = att("replica_doc");
    const nodeContentAtt = att("node_content");
    const nodeNoteAtt = att("node_note");
    const commentAtt = att("comment_doc");
    const taskPatchAtt = att("task_patch");
    const wrongCommentAtt = att("comment_wrong_target");
    const wrongBlobAtt = att("blob_wrong_target");
    await store.applyEntriesMonotonic([
      docEntityContent(docId, `body ${attUrl(replicaDocAtt)}`),
      outlineNodeEntity("nod_refs_1", docId, {
        contentMarkdown: `node ${attUrl(nodeContentAtt)}`,
        noteMarkdown: `note ${attUrl(nodeNoteAtt)}`,
      }),
    ]);

    const mutations: OutboxMutationRecord[] = [
      makeMutation(1, {
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId(docId),
        patch: { descriptionMarkdown: `task ${attUrl(taskPatchAtt)}` },
      }),
      makeMutation(2, {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: asEntityCommentId("cmt_refs_doc"),
        targetType: "document",
        targetId: docId,
        input: {
          targetType: "document",
          targetId: docId,
          anchorKind: "entity",
          color: "amber",
          bodyMarkdown: `comment ${attUrl(commentAtt)}`,
        },
      }),
      makeMutation(3, {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: asEntityCommentId("cmt_refs_wrong"),
        targetType: "task",
        targetId: docId,
        input: {
          targetType: "task",
          targetId: docId,
          anchorKind: "entity",
          color: "amber",
          bodyMarkdown: `wrong ${attUrl(wrongCommentAtt)}`,
        },
      }),
      makeMutation(4, {
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: asEntityAttachmentId("eat_refs_wrong"),
        blobId: wrongBlobAtt,
        targetType: "task",
        targetId: docId,
        role: "inline",
      }),
    ];

    const refs = await collectReferencedAttachmentIdsForDocument(docId, store, mutations);
    expectIds(refs, [replicaDocAtt, nodeContentAtt, nodeNoteAtt, commentAtt]);
  });

  test("collectReferencedAttachmentIdsForDocument uses latest content mutation, nested outline/daily ops, and lifecycle trash/restore", async () => {
    const store = new MemoryReplicaStore("refs_doc_latest");
    const nodeAtt = att("node_latest");
    const upsertAtt = att("upsert_old");
    const upsertRefAtt = att("upsert_old_ref");
    const proseAtt = att("prose_latest");
    const proseRefAtt = att("prose_ref");
    const outlineCreateAtt = att("outline_create");
    const outlineCreateNoteAtt = att("outline_create_note");
    const outlineUpdateAtt = att("outline_update");
    const outlineUpdateNoteAtt = att("outline_update_note");
    const dailyAtt = att("daily_content");
    const dailyNoteAtt = att("daily_note");
    const commentAtt = att("comment_after_prose");
    await store.applyEntriesMonotonic([
      outlineNodeEntity("nod_refs_2", docId, { contentMarkdown: `node ${attUrl(nodeAtt)}` }),
    ]);

    const proseMutations: OutboxMutationRecord[] = [
      makeMutation(1, {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: {
          spaceId,
          kind: "article",
          title: "Doc",
          contentMarkdown: `old ${attUrl(upsertAtt)}`,
          referencedAttachmentIds: [upsertRefAtt],
        },
      }),
      makeMutation(2, {
        op: "prose.patch",
        documentId: docId,
        baseVersion: 1,
        baseContentSha256: "a".repeat(64),
        contentMarkdown: `new ${attUrl(proseAtt)}`,
        referencedAttachmentIds: [proseRefAtt],
      }),
      makeMutation(3, {
        op: "outline.batch",
        entityId: docId,
        operations: [
          {
            op: "create",
            parentNodeId: null,
            contentMarkdown: `create ${attUrl(outlineCreateAtt)}`,
            noteMarkdown: `create note ${attUrl(outlineCreateNoteAtt)}`,
          },
          {
            op: "update",
            nodeId: asOutlineNodeId("nod_refs_2"),
            contentMarkdown: `update ${attUrl(outlineUpdateAtt)}`,
            noteMarkdown: `update note ${attUrl(outlineUpdateNoteAtt)}`,
          },
          {
            op: "delete",
            nodeId: asOutlineNodeId("nod_refs_deleted"),
          },
        ],
      }),
      makeMutation(4, {
        op: "daily.append",
        entityId: docId,
        date: "2026-12-01",
        nodeId: asOutlineNodeId("nod_refs_daily"),
        input: {
          contentMarkdown: `daily ${attUrl(dailyAtt)}`,
          noteMarkdown: `daily note ${attUrl(dailyNoteAtt)}`,
        },
      }),
      makeMutation(5, {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: asEntityCommentId("cmt_refs_after"),
        targetType: "document",
        targetId: docId,
        input: {
          targetType: "document",
          targetId: docId,
          anchorKind: "entity",
          color: "amber",
          bodyMarkdown: `comment ${attUrl(commentAtt)}`,
        },
      }),
    ];
    const proseRefs = await collectReferencedAttachmentIdsForDocument(docId, store, proseMutations);
    expectIds(proseRefs, [
      nodeAtt,
      proseAtt,
      proseRefAtt,
      outlineCreateAtt,
      outlineCreateNoteAtt,
      outlineUpdateAtt,
      outlineUpdateNoteAtt,
      dailyAtt,
      dailyNoteAtt,
      commentAtt,
    ]);
    expect(proseRefs.has(upsertAtt)).toBe(false);
    expect(proseRefs.has(upsertRefAtt)).toBe(false);

    const upsertMutation = proseMutations[0]!;
    const trashed = await collectReferencedAttachmentIdsForDocument(docId, store, [
      upsertMutation,
      makeMutation(6, {
        op: "object.lifecycle",
        entityType: "document",
        entityId: docId,
        transition: "trash",
      }),
    ]);
    expect(trashed.size).toBe(0);

    const restored = await collectReferencedAttachmentIdsForDocument(docId, store, [
      upsertMutation,
      makeMutation(6, {
        op: "object.lifecycle",
        entityType: "document",
        entityId: docId,
        transition: "trash",
      }),
      makeMutation(7, {
        op: "object.lifecycle",
        entityType: "document",
        entityId: docId,
        transition: "restore",
      }),
    ]);
    expectIds(restored, [nodeAtt, upsertAtt, upsertRefAtt]);

    const snapshotStore = new MemoryReplicaStore("refs_doc_snapshot");
    const snapshotAtt = att("prose_snapshot");
    const snapshotRefAtt = att("prose_snapshot_ref");
    const snapshotMutation: OutboxMutationRecord = {
      ...makeMutation(1, {
        op: "prose.patch",
        documentId: docId,
        baseVersion: 1,
        baseContentSha256: "b".repeat(64),
        contentBlobSha256: "c".repeat(64),
        referencedAttachmentIds: [snapshotRefAtt],
      }),
      sentContentSnapshot: `snapshot ${attUrl(snapshotAtt)}`,
    };
    const snapshotRefs = await collectReferencedAttachmentIdsForDocument(docId, snapshotStore, [
      snapshotMutation,
    ]);
    expectIds(snapshotRefs, [snapshotAtt, snapshotRefAtt]);
  });

  test("collectAllReferencedAttachmentIds unions replica docs and every mutation reference kind", async () => {
    const store = new MemoryReplicaStore("refs_all");
    const replicaAtt = att("all_replica");
    const proseAtt = att("all_prose");
    const taskPatchAtt = att("all_task_patch");
    const outlineAtt = att("all_outline");
    const coverAtt = att("all_cover");
    const patchCoverAtt = att("all_patch_cover");
    const commentAtt = att("all_comment");
    const bindAtt = att("all_bind");
    const taskPatchWorkAtt = att("all_task_patch_work");
    await store.applyEntriesMonotonic([
      docEntityContent(docId, `replica ${attUrl(replicaAtt)}`),
    ]);

    const mutations: OutboxMutationRecord[] = [
      makeMutation(1, {
        op: "prose.patch",
        documentId: otherDocId,
        baseVersion: 1,
        baseContentSha256: "a".repeat(64),
        contentMarkdown: `prose ${attUrl(proseAtt)}`,
        referencedAttachmentIds: [],
      }),
      makeMutation(2, {
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_refs_all"),
        patch: { descriptionMarkdown: `task ${attUrl(taskPatchAtt)}` },
      }),
      makeMutation(3, {
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_refs_all_2"),
        patch: { descriptionMarkdown: `task work ${attUrl(taskPatchWorkAtt)}` },
      }),
      makeMutation(4, {
        op: "outline.batch",
        entityId: otherDocId,
        operations: [
          {
            op: "create",
            parentNodeId: null,
            contentMarkdown: `outline ${attUrl(outlineAtt)}`,
          },
        ],
      }),
      makeMutation(5, {
        op: "object.upsert",
        entityType: "custom:asset",
        entityId: asObjectId("obj_refs_cover"),
        payload: { title: "Cover", coverBlobId: coverAtt },
      }),
      makeMutation(6, {
        op: "object.patch",
        entityType: "custom:asset",
        entityId: asObjectId("obj_refs_cover"),
        patch: { coverBlobId: patchCoverAtt },
      }),
      makeMutation(7, {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: asEntityCommentId("cmt_refs_all"),
        targetType: "document",
        targetId: otherDocId,
        input: {
          targetType: "document",
          targetId: otherDocId,
          anchorKind: "entity",
          color: "amber",
          bodyMarkdown: `comment ${attUrl(commentAtt)}`,
        },
      }),
      makeMutation(8, {
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: asEntityAttachmentId("eat_refs_all"),
        blobId: bindAtt,
        targetType: "document",
        targetId: docId,
        role: "inline",
      }),
    ];

    const refs = await collectAllReferencedAttachmentIds(store, mutations);
    expectIds(refs, [
      replicaAtt,
      proseAtt,
      taskPatchAtt,
      taskPatchWorkAtt,
      outlineAtt,
      coverAtt,
      patchCoverAtt,
      commentAtt,
      bindAtt,
    ]);
  });
});
