import { describe, expect, it } from "bun:test";
import { asDocumentId, type DocumentId } from "@inkade/core";
import type { DeadLetterRecord, OutboxMutationRecord, SyncConflictDetail } from "@inkade/sync-engine";
import {
  beginDocumentMutationAttempt,
  deriveDocumentSyncStatus,
  INITIAL_DOCUMENT_MUTATION_ACK_STATE,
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
      kind: "document.update_content",
      entityId: documentId,
      baseVersion: 1,
      contentMarkdown: "local",
      contentSha256: "sha256-local",
    },
    status,
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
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
      kind: "document.update_content",
      entityId: documentId,
      baseVersion: 1,
      contentMarkdown: "local",
      contentSha256: "sha256-local",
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
});
