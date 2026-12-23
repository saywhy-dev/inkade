import { describe, expect, test } from "bun:test";
import { asDocumentId } from "@inkade/core";
import type {
  DeadLetterRecord,
  OutboxEscapeBundle,
  OutboxMutationRecord,
} from "@inkade/sync-engine";
import type {
  ArchiveCodec,
  IsolatedOwnerEscapeBundle,
  PlatformSessionAdapter,
  RevocationDraftCandidate,
  SessionIdentity,
} from "./session-lifecycle-types.ts";
import { SessionLifecycleController } from "./session-lifecycle.ts";

const IDENTITY: SessionIdentity = {
  endpoint: "http://localhost:3456",
  accountId: "acct_escape_a",
  sessionId: "sess_escape_a",
  ownerKey: "owner_escape_a",
  workspaceId: "ws_escape_a",
};

function makeMutation(): OutboxMutationRecord {
  return {
    mutationId: "mut_escape_1",
    clientId: "cli_escape",
    clientSeq: 1,
    partitionKey: "doc:doc_escape_1",
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: asDocumentId("doc_escape_1"),
      baseVersion: 1,
      baseContentSha256: "a".repeat(64),
      contentMarkdown: "unsynced server replica body",
      contentSha256: "b".repeat(64),
      referencedAttachmentIds: [],
    },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-16T00:00:00.000Z",
    updatedAt: "2026-12-16T00:00:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

function makeDeadLetter(): DeadLetterRecord {
  return {
    mutationId: "mut_escape_dl_1",
    clientId: "cli_escape",
    clientSeq: 2,
    partitionKey: "doc:doc_escape_2",
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: asDocumentId("doc_escape_2"),
      baseVersion: 1,
      baseContentSha256: "c".repeat(64),
      contentMarkdown: "dead-letter unsynced body",
      contentSha256: "d".repeat(64),
      referencedAttachmentIds: [],
    },
    errorCode: "INTERNAL_ERROR",
    errorMessage: "boom",
    failedAt: "2026-12-16T00:00:00.000Z",
    retryable: false,
  };
}

describe("TOKEN_REVOKED isolated escape bundle preservation", () => {
  test("exports outbox/dead-letters + server-replica drafts into an owner-isolated escape bundle BEFORE physical namespace wipe", async () => {
    const events: string[] = [];
    const captured: IsolatedOwnerEscapeBundle[] = [];
    const codec: ArchiveCodec = {
      zip: () => new Uint8Array(),
      unzip: () => ({}),
    };
    const candidates: RevocationDraftCandidate[] = [
      {
        id: "conflict:doc_escape_3",
        ownerKey: IDENTITY.ownerKey,
        origin: "server_replica_edit",
        derivedFromServerReplica: true,
        serverEntityId: "doc_escape_3",
        baseVersion: 4,
        title: "Conflict Doc",
        contentMarkdown: "unsynced conflict marker body",
        updatedAt: "2026-12-16T00:01:00.000Z",
      },
      {
        id: "other-owner",
        ownerKey: "owner_other",
        origin: "server_replica_edit",
        derivedFromServerReplica: true,
        serverEntityId: "doc_other",
        title: "Other",
        contentMarkdown: "must not isolate",
        updatedAt: "2026-12-16T00:01:00.000Z",
      },
    ];
    const adapter: PlatformSessionAdapter = {
      archiveCodec: codec,
      listNamespaces: () => ["ns_escape_a"],
      listNamespacesForIdentity: () => ["ns_escape_a"],
      freezeWrites: () => Promise.resolve(),
      releaseWrites: () => Promise.resolve(),
      flushAllDrafts: () => Promise.resolve(),
      inspectNamespace: (namespace) =>
        Promise.resolve({
          namespace,
          pending: 0,
          conflicts: 0,
          deadLetters: 0,
          attachments: 0,
          mergeReviews: 0,
        }),
      syncActive: () => Promise.resolve(),
      exportEscapeBundle: (namespace): Promise<OutboxEscapeBundle> => {
        events.push(`export:${namespace}`);
        return Promise.resolve({
          exportedAt: "2026-12-16T00:00:00.000Z",
          namespace,
          mutations: [makeMutation()],
          deadLetters: [makeDeadLetter()],
          pendingBlobs: [],
        });
      },
      deliverBackup: () => Promise.resolve(),
      revokeRemoteSession: () => Promise.resolve({ status: "skipped" }),
      clearCredentialsAndCaches: () => {
        events.push("clearCredentials");
        return Promise.resolve();
      },
      deleteNamespaceStoragePhysically: (namespace) => {
        events.push(`delete:${namespace}`);
        return Promise.resolve();
      },
      persistGenerationFence: () => Promise.resolve(),
      readPersistedGenerationFence: () => Promise.resolve(null),
      broadcastGenerationFence: () => Promise.resolve(),
      collectRevocationDraftCandidates: () => Promise.resolve(candidates),
      readOwnerIsolatedDrafts: () => Promise.resolve([]),
      persistIsolatedOwnerEscapeBundle: (input) => {
        events.push("persistEscapeBundle");
        captured.push(input);
        return Promise.resolve();
      },
      readIsolatedOwnerEscapeBundle: (ownerKey) =>
        Promise.resolve(captured.find((item) => item.ownerKey === ownerKey) ?? null),
      recordClosedSetAudit: () => Promise.resolve(),
    };

    const ctrl = new SessionLifecycleController({ adapter, initialIdentity: IDENTITY });
    const outcome = await ctrl.handleAuthEvent({
      kind: "token_revoked",
      code: "TOKEN_REVOKED",
      reason: "token_revoked",
      generation: ctrl.getGeneration(),
      identity: {
        endpoint: IDENTITY.endpoint,
        accountId: IDENTITY.accountId,
        sessionId: IDENTITY.sessionId,
      },
    });

    expect(outcome.action).toBe("token_revoked");
    expect(outcome.localCleared).toBe(true);
    expect(events.indexOf("export:ns_escape_a")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("persistEscapeBundle")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("export:ns_escape_a")).toBeLessThan(events.indexOf("delete:ns_escape_a"));
    expect(events.indexOf("persistEscapeBundle")).toBeLessThan(events.indexOf("delete:ns_escape_a"));

    expect(captured).toHaveLength(1);
    const bundle = captured[0]!;
    expect(bundle.ownerKey).toBe(IDENTITY.ownerKey);
    expect(bundle.namespaces[0]?.namespace).toBe("ns_escape_a");
    expect(bundle.namespaces[0]?.bundle.mutations).toHaveLength(1);
    expect(bundle.namespaces[0]?.bundle.deadLetters).toHaveLength(1);
    expect(bundle.serverReplicaDrafts.map((draft) => draft.id)).toEqual([
      "escape:conflict:doc_escape_3",
    ]);
    expect(bundle.serverReplicaDrafts[0]?.contentMarkdown).toBe("unsynced conflict marker body");

    const readBack = await ctrl.readIsolatedEscapeBundle(IDENTITY.ownerKey);
    expect(readBack?.namespaces[0]?.bundle.deadLetters[0]?.mutationId).toBe("mut_escape_dl_1");
    expect(await ctrl.readIsolatedEscapeBundle("owner_other")).toBeNull();
  });
});
