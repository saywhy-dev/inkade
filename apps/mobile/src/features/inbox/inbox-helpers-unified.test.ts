import { describe, expect, test } from "bun:test";
import {
  asApprovalId,
  asAuditBatchId,
  asBriefingJobId,
  asBriefingRunId,
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type AgentBriefingRunRecord,
  type DocumentSummary,
  type InboxFeedCommentReplyItem,
  type InboxFeedResponse,
} from "@inkade/core";
import { enUS, initInkadeI18n, t } from "@inkade/i18n";
import {
  buildMobileUnifiedInbox,
  computeInboxBadgeCount,
  extractMobileInboxFeed,
  filterInboxItemsBySegment,
  formatInboxSnoozeWakeTime,
  formatMobileBriefingError,
} from "./inbox-helpers.ts";

const WS_ID = asWorkspaceId("ws_inbox_helpers");
const SPACE_INBOX = asSpaceId("spc_inbox");
const SPACE_RESEARCH = asSpaceId("spc_research");
const FIXED_ISO = "2026-12-08T09:00:00.000Z";
const NOW_MS = Date.parse("2026-12-08T10:00:00.000Z");

function makeDoc(id: string, overrides: Partial<DocumentSummary> = {}): DocumentSummary {
  return {
    id: asDocumentId(id),
    workspaceId: WS_ID,
    spaceId: SPACE_INBOX,
    kind: "article",
    visibility: "user",
    title: `Doc ${id}`,
    slug: id,
    dailyDate: null,
    excerpt: `Excerpt ${id}`,
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    trashGeneration: null,
    ...overrides,
  };
}

function makeBinding(id: string, overrides: Partial<AdeThreadBinding> = {}): AdeThreadBinding {
  return {
    id: asThreadBindingId(id),
    workspaceId: WS_ID,
    spaceId: SPACE_RESEARCH,
    target: { entityType: "document", entityId: "doc_approval_target" },
    targetTitle: "Approval target",
    adeKind: "codex",
    externalWorkspaceId: null,
    externalThreadId: `ext_${id}`,
    deepLink: null,
    title: `Thread ${id}`,
    status: "running",
    lastSummary: "Working",
    unreadResult: false,
    lastSyncedAt: FIXED_ISO,
    createdAt: FIXED_ISO,
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
    activities: [],
    anchor: null,
    createdByTokenId: null,
    tokenScopeSummary: null,
    runningSince: null,
    parentBindingId: null,
    progressSteps: [],
    pendingApproval: null,
    steeringQueue: [],
    ...overrides,
  };
}

function makeRun(
  id: string,
  overrides: Partial<AgentBriefingRunRecord> = {},
): AgentBriefingRunRecord {
  return {
    id: asBriefingRunId(id),
    jobId: asBriefingJobId("bjob_helpers"),
    jobName: "Morning Digest",
    workspaceId: WS_ID,
    triggerKind: "schedule",
    status: "failed",
    batchId: null,
    documentId: null,
    summary: null,
    citations: [],
    errorMessage: "Gateway timeout",
    dismissedAt: null,
    durationMs: 900,
    startedAt: FIXED_ISO,
    finishedAt: FIXED_ISO,
    ...overrides,
  };
}

function makeCommentReply(): InboxFeedCommentReplyItem {
  return {
    kind: "comment_reply",
    id: "cmt_reply_helpers",
    commentId: asEntityCommentId("cmt_helpers_reply"),
    parentId: null,
    targetType: "document",
    targetId: "doc_comment_target",
    targetTitle: "Comment target",
    spaceId: SPACE_RESEARCH,
    anchorKind: "text_quote",
    quote: "quoted text",
    authorType: "human",
    authorName: "Alice",
    bodyMarkdown: "Please verify this reply",
    commentStatus: "open",
    updatedAt: FIXED_ISO,
    isRead: false,
  };
}

describe("Unified inbox helper buckets", () => {
  test("keeps exceptions, digests, comment replies, clips, and snoozed items in separate buckets", () => {
    const digestDoc = makeDoc("doc_digest", {
      spaceId: SPACE_RESEARCH,
      unreadAgentUpdate: true,
      updatedAt: "2026-12-08T08:00:00.000Z",
    });
    const clipDoc = makeDoc("doc_clip", {
      kind: "clip",
      spaceId: SPACE_RESEARCH,
      updatedAt: "2026-12-08T07:00:00.000Z",
    });
    const inboxDoc = makeDoc("doc_inbox", { updatedAt: "2026-12-08T06:00:00.000Z" });
    const snoozedDoc = makeDoc("doc_snoozed", {
      triage: {
        archived: false,
        snoozedUntil: "2026-12-09T09:00:00.000Z",
        markedUnread: false,
        noteMarkdown: null,
      },
});
    const archivedDoc = makeDoc("doc_archived", {
      triage: { archived: true, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
});
    const trashedDoc = makeDoc("doc_trashed", { trashedAt: FIXED_ISO });
    const approvalBinding = makeBinding("thr_helper_approval", {
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_helper_1"),
        action: "Apply patch",
        risk: "medium",
        question: "Apply patch?",
        decision: null,
        decidedAt: null,
      },
    });
    const failedBinding = makeBinding("thr_helper_failed", {
      status: "failed",
      target: { entityType: "task", entityId: "tsk_helper_failed" },
      lastSummary: "Network timeout",
    });
    const failedRun = makeRun("brf_helper_failed");
    const succeededRun = makeRun("brf_helper_ok", {
      status: "succeeded",
      batchId: asAuditBatchId("bat_helper_digest"),
      documentId: digestDoc.id,
      summary: "Agent updated two sections",
    });

    const result = buildMobileUnifiedInbox({
      docs: [digestDoc, clipDoc, inboxDoc, snoozedDoc, archivedDoc, trashedDoc],
      bindings: [approvalBinding, failedBinding],
      briefingRuns: [failedRun, succeededRun],
      commentReplies: [makeCommentReply()],
      inboxSpaceId: SPACE_INBOX,
      nowMs: NOW_MS,
    });

    expect(result.pending.map((entry) => entry.kind)).toEqual([
      "approval",
      "briefing_failed",
      "failed_binding",
      "comment_reply",
      "digest",
    ]);
    expect(result.clips.map((entry) => entry.doc.id)).toEqual([
      asDocumentId("doc_clip"),
      asDocumentId("doc_inbox"),
    ]);
    expect(result.snoozed.map((entry) => entry.kind)).toEqual(["clip"]);
    expect(result.snoozed[0]?.snoozedUntil).toBe("2026-12-09T09:00:00.000Z");
    expect(result.counts).toEqual({
      pending: 5,
      clips: 2,
      snoozed: 1,
      exceptions: 3,
      digest: 1,
      commentReplies: 1,
    });

    const digest = result.pending.find((entry) => entry.kind === "digest");
    expect(digest?.kind === "digest" ? digest.batchId : null).toBe(
      asAuditBatchId("bat_helper_digest"),
    );

    expect(filterInboxItemsBySegment(result.pending, "pending")).toHaveLength(5);
    expect(filterInboxItemsBySegment(result.snoozed, "snoozed")).toHaveLength(1);
    expect(filterInboxItemsBySegment(result.clips, "clips")).toHaveLength(2);
    expect(computeInboxBadgeCount(result.pending, 0, 2)).toBe(7);
  });

  test("extracts comment replies from the feed and formats a localizable wake time", () => {
    const doc = makeDoc("doc_feed");
    const reply = makeCommentReply();
    const feed: InboxFeedResponse = {
      items: [
        {
          kind: "triage",
          id: "feed_triage_1",
          documentId: doc.id,
          spaceId: doc.spaceId,
          documentKind: doc.kind,
          title: doc.title,
          updatedAt: doc.updatedAt,
          isRead: false,
          document: doc,
        },
        reply,
      ],
      nextCursor: null,
      counts: {
        total: 2,
        unread: 2,
        triage: 1,
        agent_update: 0,
        thread_waiting: 0,
        comment_reply: 1,
      },
    };

    const extracted = extractMobileInboxFeed(feed);
    expect(extracted.docs.map((item) => item.id)).toEqual([doc.id]);
    expect(extracted.commentReplies.map((item) => item.id)).toEqual([reply.id]);
    expect(extractMobileInboxFeed(undefined)).toEqual({ docs: [], commentReplies: [] });

    const wake = formatInboxSnoozeWakeTime("2026-12-09T09:00:00.000Z", "en-US");
    expect(wake).not.toBe("not-a-date");
    expect(wake).toMatch(/\d{1,2}:\d{2}/);
    expect(formatInboxSnoozeWakeTime("not-a-date", "en-US")).toBe("not-a-date");

    initInkadeI18n("en-US");
    expect(formatMobileBriefingError("429 Rate limit exceeded", enUS.inbox.briefingFailedTitle, t)).toBe(
      enUS.errors.rateLimited,
    );
    expect(
      formatMobileBriefingError(
        "Unhandled TypeError: raw internal exception at worker.ts:91",
        enUS.inbox.briefingFailedTitle,
        t,
      ),
    ).toBe(enUS.inbox.briefingFailedTitle);
  });
});
