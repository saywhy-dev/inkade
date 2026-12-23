import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  type InboxFeedCommentReplyItem,
  type InboxFeedResponse,
  type InboxFeedTriageItem,
  type WhoAmIResponse,
} from "@inkade/core";
import { asUserId } from "@inkade/core/pure";
import { MemoryReplicaStore } from "@inkade/sync-engine";
import { QueryClient } from "@tanstack/react-query";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { FIXED_TEST_ISO, makeTestDocument } from "../../test-helpers.ts";
import { syncInboxFeedCachesFromReplica } from "./replica-inbox-feed-sync.ts";

const SPACE_ID = asSpaceId("spc_daily");
const DELETED_DOC_ID = asDocumentId("doc_deleted_feed");

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
}

function makeWhoAmI(userId: string): WhoAmIResponse {
  const scope = {
    permission: "admin" as const,
    spaceIds: "*" as const,
    includeDescendants: true,
    denyHardDelete: false,
  };
  return {
    workspaceId: asWorkspaceId("ws_default"),
    principalKind: "user",
    tokenId: null,
    tokenName: "test-token",
    userId: asUserId(userId),
    scope,
    visibleSpaces: [],
    effectiveSummary: {
      permission: scope.permission,
      allowedSpaceIds: scope.spaceIds,
      includeDescendants: scope.includeDescendants,
      tagAllowlist: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: scope.denyHardDelete,
    },
  };
}

function makeComment(
  id: string,
  authorId: string,
  overrides: Partial<InboxFeedCommentReplyItem> = {},
): InboxFeedCommentReplyItem {
  return {
    kind: "comment_reply",
    id,
    commentId: asEntityCommentId(id),
    parentId: null,
    targetType: "document",
    targetId: asDocumentId("doc_target"),
    targetTitle: "Target Doc",
    spaceId: SPACE_ID,
    anchorKind: "entity",
    quote: "",
    authorType: "human",
    authorId,
    authorName: "Author",
    bodyMarkdown: "Comment body",
    commentStatus: "open",
    updatedAt: FIXED_TEST_ISO,
    isRead: false,
    ...overrides,
  };
}

function makeTriageItem(documentId: string, isRead = false): InboxFeedTriageItem {
  return {
    kind: "triage",
    id: `triage:${documentId}`,
    documentId: asDocumentId(documentId),
    spaceId: SPACE_ID,
    documentKind: "article",
    title: documentId,
    updatedAt: FIXED_TEST_ISO,
    isRead,
    document: makeTestDocument({ id: asDocumentId(documentId), spaceId: SPACE_ID }),
  };
}

describe("replica inbox feed viewer filtering and count deltas", () => {
  test("precisely decrements page counts only for newly removed self comments and deleted documents", async () => {
    const qc = makeQueryClient();
    const replicaStore = new MemoryReplicaStore("inbox_feed_counts");
    const feedKey = inkadeQueryKeys.inboxFeed({});
    const selfHuman = makeComment("cmt_self_human", "usr_me");
    const selfCollaborator = makeComment("cmt_self_collab", "usr_me", {
      authorType: "collaborator",
    });
    const otherUser = makeComment("cmt_other_user", "usr_alice", {
      authorType: "collaborator",
    });
    const agent = makeComment("cmt_agent", "tok_1", {
      authorType: "agent",
      authorId: "tok_1",
    });
    const deletedTriage = makeTriageItem(DELETED_DOC_ID);
    qc.setQueryData<InboxFeedResponse>(feedKey, {
      items: [deletedTriage, selfHuman, selfCollaborator, otherUser, agent],
      nextCursor: null,
      counts: {
        total: 12,
        unread: 9,
        triage: 3,
        agent_update: 2,
        thread_waiting: 1,
        comment_reply: 4,
        commentUnread: 3,
        actionableCount: 6,
      },
    });

    await syncInboxFeedCachesFromReplica(qc, replicaStore, {
      online: true,
      viewerUserId: "usr_me",
      deletedDocumentIds: new Set([DELETED_DOC_ID]),
    });

    const patched = qc.getQueryData<InboxFeedResponse>(feedKey);
    expect(patched?.items.map((item) => item.id)).toEqual([otherUser.id, agent.id]);
    expect(patched?.counts).toEqual({
      total: 9,
      unread: 6,
      triage: 2,
      agent_update: 2,
      thread_waiting: 1,
      comment_reply: 2,
      commentUnread: 1,
      actionableCount: 5,
    });
  });

  test("explicit viewerUserId null overrides cached whoami and preserves self-authored comments", async () => {
    const qc = makeQueryClient();
    const replicaStore = new MemoryReplicaStore("inbox_feed_explicit_null");
    const feedKey = inkadeQueryKeys.inboxFeed({});
    qc.setQueryData(inkadeQueryKeys.whoami(), makeWhoAmI("usr_me"));
    qc.setQueryData<InboxFeedResponse>(feedKey, {
      items: [makeComment("cmt_self_kept", "usr_me")],
      nextCursor: null,
      counts: {
        total: 5,
        unread: 2,
        triage: 1,
        agent_update: 0,
        thread_waiting: 0,
        comment_reply: 2,
        commentUnread: 1,
        actionableCount: 1,
      },
    });

    await syncInboxFeedCachesFromReplica(qc, replicaStore, {
      online: true,
      viewerUserId: null,
    });

    const untouched = qc.getQueryData<InboxFeedResponse>(feedKey);
    expect(untouched?.items.map((item) => item.id)).toEqual(["cmt_self_kept"]);
    expect(untouched?.counts).toEqual({
      total: 5,
      unread: 2,
      triage: 1,
      agent_update: 0,
      thread_waiting: 0,
      comment_reply: 2,
      commentUnread: 1,
      actionableCount: 1,
    });
  });

  test("cold-start sync re-filters cached inbox feed when whoami arrives later", async () => {
    const qc = makeQueryClient();
    const replicaStore = new MemoryReplicaStore("inbox_feed_cold_start");
    const feedKey = inkadeQueryKeys.inboxFeed({});
    qc.setQueryData<InboxFeedResponse>(feedKey, {
      items: [
        makeComment("cmt_self_cold", "usr_me"),
        makeComment("cmt_other_cold", "usr_alice", { authorType: "collaborator" }),
      ],
      nextCursor: null,
      counts: {
        total: 4,
        unread: 3,
        triage: 0,
        agent_update: 0,
        thread_waiting: 0,
        comment_reply: 2,
        commentUnread: 2,
        actionableCount: 2,
      },
    });

    await syncInboxFeedCachesFromReplica(qc, replicaStore, { online: true });
    expect(
      qc.getQueryData<InboxFeedResponse>(feedKey)?.items.map((item) => item.id),
    ).toEqual(["cmt_self_cold", "cmt_other_cold"]);

    qc.setQueryData(inkadeQueryKeys.whoami(), makeWhoAmI("usr_me"));
    await new Promise((resolve) => setTimeout(resolve, 25));

    const filtered = qc.getQueryData<InboxFeedResponse>(feedKey);
    expect(filtered?.items.map((item) => item.id)).toEqual(["cmt_other_cold"]);
    expect(filtered?.counts).toEqual({
      total: 3,
      unread: 2,
      triage: 0,
      agent_update: 0,
      thread_waiting: 0,
      comment_reply: 1,
      commentUnread: 1,
      actionableCount: 2,
    });
  });

  test("EXT-37 read flips update actionableCount only for triage/thread_waiting, not agent_update", async () => {
    const qc = makeQueryClient();
    const replicaStore = new MemoryReplicaStore("inbox_feed_ext37_actionable");
    const agentDocId = asDocumentId("doc_agent_upd");
    const triageDocId = asDocumentId("doc_triage_flip");
    const agentDocV1 = makeTestDocument({
      id: agentDocId,
      spaceId: SPACE_ID,
      version: 1,
      unreadAgentUpdate: true,
    });
    const triageDocV1 = makeTestDocument({
      id: triageDocId,
      spaceId: SPACE_ID,
      version: 1,
      triage: { archived: false, snoozedUntil: null, markedUnread: false, noteMarkdown: null },
    });
    const feedKey = inkadeQueryKeys.inboxFeed({});
    qc.setQueryData<InboxFeedResponse>(feedKey, {
      items: [
        {
          kind: "agent_update",
          id: `agent_update:${agentDocId}`,
          documentId: agentDocId,
          spaceId: SPACE_ID,
          documentKind: "article",
          title: agentDocV1.title,
          updatedAt: FIXED_TEST_ISO,
          isRead: false,
          document: agentDocV1,
        },
        {
          kind: "triage",
          id: `triage:${triageDocId}`,
          documentId: triageDocId,
          spaceId: SPACE_ID,
          documentKind: "article",
          title: triageDocV1.title,
          updatedAt: FIXED_TEST_ISO,
          isRead: false,
          document: triageDocV1,
        },
      ],
      nextCursor: null,
      counts: {
        total: 2,
        unread: 2,
        triage: 1,
        agent_update: 1,
        thread_waiting: 0,
        comment_reply: 0,
        commentUnread: 0,
        actionableCount: 1,
      },
    });

    await replicaStore.applyEntriesMonotonic([
      {
        key: `document:${agentDocId}`,
        entityType: "document",
        entityId: agentDocId,
        spaceId: SPACE_ID,
        scopeRootType: "document",
        scopeRootId: agentDocId,
        syncSeq: 2,
        version: 2,
        updatedAt: "2026-12-23T01:00:00.000Z",
        data: { ...agentDocV1, version: 2, unreadAgentUpdate: false },
      },
    ]);
    await syncInboxFeedCachesFromReplica(qc, replicaStore, {
      online: true,
      pulledDocumentIds: new Set([agentDocId]),
    });
    const afterAgentRead = qc.getQueryData<InboxFeedResponse>(feedKey);
    expect(afterAgentRead?.counts.unread).toBe(1);
    expect(afterAgentRead?.counts.actionableCount).toBe(1);

    await replicaStore.applyEntriesMonotonic([
      {
        key: `document:${triageDocId}`,
        entityType: "document",
        entityId: triageDocId,
        spaceId: SPACE_ID,
        scopeRootType: "document",
        scopeRootId: triageDocId,
        syncSeq: 3,
        version: 2,
        updatedAt: "2026-12-23T02:00:00.000Z",
        data: {
          ...triageDocV1,
          version: 2,
          triage: { archived: true, snoozedUntil: null, markedUnread: false, noteMarkdown: null },
        },
      },
    ]);
    await syncInboxFeedCachesFromReplica(qc, replicaStore, {
      online: true,
      pulledDocumentIds: new Set([triageDocId]),
    });
    const afterTriageRead = qc.getQueryData<InboxFeedResponse>(feedKey);
    expect(afterTriageRead?.counts.unread).toBe(0);
    expect(afterTriageRead?.counts.actionableCount).toBe(0);
  });
});
