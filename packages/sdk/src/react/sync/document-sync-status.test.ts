import { describe, expect, it } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asObjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  sha256Hex,
  type CustomEntityType,
  type DocumentId,
  type ObjectBlobRecord,
} from "@inkade/core";
import {
  MemoryReplicaStore,
  type DeadLetterRecord,
  type OutboxMutationRecord,
  type SyncConflictDetail,
} from "@inkade/sync-engine";
import { readReplicaAttachments, readReplicaObjectBlobs } from "../replica/replica-readers.ts";
import {
  beginDocumentMutationAttempt,
  deriveDocumentSyncStatus,
  INITIAL_DOCUMENT_MUTATION_ACK_STATE,
  isDocumentScopedMutation,
  recordDocumentMutationAck,
} from "./document-sync-status.ts";

const DOC_A = asDocumentId("doc_p2_20_status_a");
const DOC_B = asDocumentId("doc_p2_20_status_b");

function makeMutation(
  mutationId: string,
  documentId: DocumentId,
  status: OutboxMutationRecord["status"],
  conflictDetail?: SyncConflictDetail,
): OutboxMutationRecord {
  return {
    mutationId,
    clientId: "client_p2_20",
    clientSeq: 1,
    partitionKey: `doc:${documentId}`,
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId,
      baseVersion: 1,
      baseContentSha256: sha256Hex(""),
      contentMarkdown: "local",
      contentSha256: sha256Hex("local"),
      referencedAttachmentIds: [],
    },
    status,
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
    ...(conflictDetail ? { conflictDetail } : {}),
  };
}

function makeDeadLetter(mutationId: string, documentId: DocumentId): DeadLetterRecord {
  return {
    mutationId,
    clientId: "client_p2_20",
    clientSeq: 2,
    partitionKey: `doc:${documentId}`,
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId,
      baseVersion: 1,
      baseContentSha256: sha256Hex(""),
      contentMarkdown: "local",
      contentSha256: sha256Hex("local"),
      referencedAttachmentIds: [],
    },
    errorCode: "PUSH_FAILED",
    errorMessage: "push failed",
    failedAt: "2026-12-01T00:00:02.000Z",
    retryable: true,
  };
}

const CONFLICT_DETAIL: SyncConflictDetail = {
  entityId: DOC_A,
  serverVersion: 9,
  serverContentMarkdown: "server B",
  localContentMarkdown: "local A",
  baseVersion: 4,
  reason: "version_conflict",
  detectedAt: "2026-12-01T00:00:03.000Z",
};

describe("P2-20 deriveDocumentSyncStatus", () => {
  it("keeps a locally queued save out of synced while online and marks it local-only while offline", () => {
    const mutation = makeMutation("mut_p2_20_pending", DOC_A, "pending");
    const online = deriveDocumentSyncStatus({
      documentId: DOC_A,
      autosaveStatus: "saved",
      mutations: [mutation],
      online: true,
    });
    const offline = deriveDocumentSyncStatus({
      documentId: DOC_A,
      autosaveStatus: "saved",
      mutations: [mutation],
      online: false,
    });

    expect(online.status).toBe("pending_sync");
    expect(offline.status).toBe("local_only");
    expect(online.pendingMutationIds).toEqual(["mut_p2_20_pending"]);
  });

  it("lets a current-document conflict win over an already saved status", () => {
    const status = deriveDocumentSyncStatus({
      documentId: DOC_A,
      autosaveStatus: "saved",
      isDirty: false,
      mutations: [makeMutation("mut_p2_20_conflict", DOC_A, "conflict", CONFLICT_DETAIL)],
    });

    expect(status.status).toBe("conflict");
    expect(status.conflictMutationId).toBe("mut_p2_20_conflict");
    expect(status.conflictServerVersion).toBe(9);
  });

  it("never lets another document's conflict pollute the current document", () => {
    const status = deriveDocumentSyncStatus({
      documentId: DOC_A,
      autosaveStatus: "saved",
      mutations: [makeMutation("mut_p2_20_other_conflict", DOC_B, "conflict", { ...CONFLICT_DETAIL, entityId: DOC_B })],
    });

    expect(status.status).toBe("synced");
    expect(status.conflictMutationId).toBeNull();
  });

  it("reports partial_failed from the current document's dead letters only", () => {
    const status = deriveDocumentSyncStatus({
      documentId: DOC_A,
      autosaveStatus: "saved",
      deadLetters: [makeDeadLetter("dl_p2_20_a", DOC_A), makeDeadLetter("dl_p2_20_b", DOC_B)],
    });

    expect(status.status).toBe("partial_failed");
    expect(status.failedMutationIds).toEqual(["dl_p2_20_a"]);
  });

  it("returns to synced only after the conflict record is gone and no local edit remains", () => {
    const status = deriveDocumentSyncStatus({
      documentId: DOC_A,
      autosaveStatus: "saved",
      isDirty: false,
      mutations: [],
      deadLetters: [],
    });

    expect(status.status).toBe("synced");
  });
});

describe("P2-20 recordDocumentMutationAck monotonic guard", () => {
  it("rejects a late success receipt after a newer attempt or conflict", () => {
    const first = beginDocumentMutationAttempt(INITIAL_DOCUMENT_MUTATION_ACK_STATE);
    const second = beginDocumentMutationAttempt(first.state);
    const conflicted = recordDocumentMutationAck(second.state, {
      sequence: second.sequence,
      mutationId: null,
      outcome: "conflict",
    }).state;
    const appliedLate = recordDocumentMutationAck(conflicted, {
      sequence: first.sequence,
      mutationId: "mut_p2_20_old",
      outcome: "applied",
    });
    const appliedNewerAttemptLate = recordDocumentMutationAck(second.state, {
      sequence: first.sequence,
      mutationId: "mut_p2_20_old",
      outcome: "applied",
    });

    expect(appliedLate.accepted).toBe(false);
    expect(appliedLate.state.lastAppliedSequence).toBe(0);
    expect(appliedNewerAttemptLate.accepted).toBe(false);
    expect(second.sequence).toBeGreaterThan(first.sequence);
  });

  it("accepts the newest success receipt for the newest attempt", () => {
    const attempt = beginDocumentMutationAttempt(INITIAL_DOCUMENT_MUTATION_ACK_STATE);
    const accepted = recordDocumentMutationAck(attempt.state, {
      sequence: attempt.sequence,
      mutationId: "mut_p2_20_new",
      outcome: "applied",
    });

    expect(accepted.accepted).toBe(true);
    expect(accepted.state.lastAppliedMutationId).toBe("mut_p2_20_new");
  });

  it("scopes V3 document ops and object_blob mutations strictly by target document", () => {
    const upsertDoc: OutboxMutationRecord = {
      ...makeMutation("mut_v3_upsert", DOC_A, "pending"),
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: DOC_A,
        payload: { spaceId: asSpaceId("spc_1"), kind: "article", title: "A", contentMarkdown: "hi" },
      },
    };
    const blobOnDoc: OutboxMutationRecord = {
      ...makeMutation("mut_v3_blob_doc", DOC_A, "pending"),
      op: {
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: asEntityAttachmentId("eat_1"),
        blobId: asAttachmentId("att_1"),
        targetType: "document",
        targetId: DOC_A,
        role: "inline",
      },
    };
    const blobOnTask: OutboxMutationRecord = {
      ...makeMutation("mut_v3_blob_task", DOC_B, "pending"),
      partitionKey: "task:tsk_1",
      op: {
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: asEntityAttachmentId("eat_2"),
        blobId: asAttachmentId("att_2"),
        targetType: "task",
        targetId: asTaskId("tsk_1"),
        role: "inline",
      },
    };

    expect(isDocumentScopedMutation(DOC_A, upsertDoc)).toBe(true);
    expect(isDocumentScopedMutation(DOC_A, blobOnDoc)).toBe(true);
    expect(isDocumentScopedMutation(DOC_A, blobOnTask)).toBe(false);
  });

  it("reads object_blob records strictly with canonical blobId (zero legacy field mixing)", async () => {
    const store = new MemoryReplicaStore("doc_status_object_blob");
    const attId = asAttachmentId("att_canon_1");
    const customType: CustomEntityType = "custom:reading_note";
    const blob: ObjectBlobRecord = {
      id: asEntityAttachmentId("eat_canon_1"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      objectType: customType,
      objectId: asObjectId("obj_canon_1"),
      blobId: attId,
      role: "inline",
      source: "explicit",
      sourceRefId: "",
      createdAt: "2026-12-01T00:00:00.000Z",
      deletedAt: null,
    };
    await store.applyEntriesMonotonic([
      {
        key: `object_blob:${blob.id}`,
        entityType: "object_blob",
        entityId: blob.id,
        spaceId: blob.spaceId,
        scopeRootType: customType,
        scopeRootId: blob.objectId,
        syncSeq: 1,
        version: 1,
        updatedAt: blob.createdAt,
        data: blob,
      },
      {
        key: `attachment_meta:${attId}`,
        entityType: "attachment_meta",
        entityId: attId,
        spaceId: blob.spaceId,
        scopeRootType: null,
        scopeRootId: null,
        syncSeq: 2,
        version: 1,
        updatedAt: blob.createdAt,
        data: {
          id: attId,
          workspaceId: blob.workspaceId,
          sha256: "a".repeat(64),
          filename: "cover.png",
          mimeType: "image/png",
          sizeBytes: 128,
          extractionStatus: "none",
          extractedText: null,
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
          createdByType: "human",
          createdAt: blob.createdAt,
        },
      },
    ]);

    const readBlobs = await readReplicaObjectBlobs(store, {
      objectType: customType,
      objectId: "obj_canon_1",
      blobId: attId,
    });
    expect(readBlobs).toHaveLength(1);
    expect(readBlobs[0]?.blobId).toBe(attId);
    const readAtts = await readReplicaAttachments(store, {
      entityType: customType,
      entityId: "obj_canon_1",
    });
    expect(readAtts.map((a) => a.id)).toEqual([attId]);
  });
});
