import { afterEach, beforeAll, describe, expect, test } from "bun:test";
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
  computeTomorrowMorningIso,
  type AgentBriefingRunRecord,
  type InboxFeedCommentReplyItem,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import type { OutboxMutationRecord } from "@inkade/sync-engine";
import { useAppStore } from "../../store/app-store.ts";
import { createMobileSeedState, SEED_FIXED_ISO } from "../../test-utils/rn-mock-fixtures.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let InboxTabScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  InboxTabScreen = (await import("../../../app/(tabs)/inbox.tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function makeSyncConflict(): OutboxMutationRecord {
  return {
    mutationId: "mut_conflict_inbox_1",
    clientId: "cli_mobile_inbox_test",
    clientSeq: 1,
    partitionKey: "document:doc_clip_1",
    groupId: null,
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: asDocumentId("doc_clip_1"),
      baseVersion: 1,
      baseContentSha256: "0".repeat(64),
      contentMarkdown: "Local draft content",
      contentSha256: "sha256_mock_conflict",
      referencedAttachmentIds: [],
    },
    status: "conflict",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-09T09:00:00.000Z",
    updatedAt: "2026-12-09T09:00:00.000Z",
    conflictDetail: {
      entityId: asDocumentId("doc_clip_1"),
      baseVersion: 1,
      serverVersion: 2,
      reason: "version_conflict",
      detectedAt: "2026-12-09T09:00:00.000Z",
      localContentMarkdown: "Local draft content",
      serverContentMarkdown: "Server authoritative content",
    },
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
  };
}

function makeCommentReply(): InboxFeedCommentReplyItem {
  return {
    kind: "comment_reply",
    id: "cmt_reply_inbox_1",
    commentId: asEntityCommentId("cmt_inbox_reply_1"),
    parentId: null,
    targetType: "document",
    targetId: "doc_article_1",
    targetTitle: "Mobile Architecture Blueprint",
    spaceId: asSpaceId("spc_research"),
    anchorKind: "text_quote",
    quote: "Offline-first sync notes",
    authorType: "human",
    authorName: "Alice",
    bodyMarkdown: "Can you double-check the retry semantics?",
    commentStatus: "open",
    updatedAt: SEED_FIXED_ISO,
    isRead: false,
  };
}

function buildInboxSeed() {
  const base = createMobileSeedState();
  const digestDoc = {
    ...base.documents[0]!,
    id: asDocumentId("doc_digest_1"),
    title: "Agent digest for release notes",
    unreadAgentUpdate: true,
    contentMarkdown: "Digest body",
    excerpt: "Digest body",
  };
  const approvalBinding = {
    ...base.threadBindings[0]!,
    id: asThreadBindingId("thr_inbox_approval"),
    title: "Apply release patch",
    status: "waiting_input" as const,
    pendingApproval: {
      id: asApprovalId("apr_inbox_1"),
      action: "Apply release patch",
      risk: "medium" as const,
      question: "Apply the generated patch?",
      context: "Review the inline diff before applying",
      diffPreview: { oldSnippet: "old line", newSnippet: "new line" },
      decision: null,
      decidedAt: null,
    },
  };
  const failedBinding = {
    ...base.threadBindings[1]!,
    id: asThreadBindingId("thr_inbox_failed"),
    title: "Failed background sync",
    status: "failed" as const,
    pendingApproval: null,
    lastSummary: "Network timeout while syncing",
  };
  const failedRun: AgentBriefingRunRecord = {
    id: asBriefingRunId("brf_fail_inbox_1"),
    jobId: asBriefingJobId("bjob_inbox_1"),
    jobName: "Morning Digest",
    workspaceId: asWorkspaceId("ws_main"),
    triggerKind: "schedule",
    status: "failed",
    batchId: null,
    documentId: null,
    summary: null,
    citations: [],
    errorMessage: "Unhandled TypeError: secret SQL trace at worker.ts:91",
    dismissedAt: null,
    durationMs: 1200,
    startedAt: SEED_FIXED_ISO,
    finishedAt: SEED_FIXED_ISO,
  };
  const succeededRun: AgentBriefingRunRecord = {
    ...failedRun,
    id: asBriefingRunId("brf_ok_inbox_1"),
    status: "succeeded",
    batchId: asAuditBatchId("bat_brief_inbox_1"),
    documentId: digestDoc.id,
    summary: "Agent updated release notes",
    errorMessage: null,
  };
  return {
    seedData: {
      documents: [digestDoc, ...base.documents],
      threadBindings: [approvalBinding, failedBinding, ...base.threadBindings.slice(1)],
      briefingRuns: [failedRun, succeededRun],
      inboxFeedItems: [makeCommentReply()],
    },
    seedOutboxRecords: [makeSyncConflict()],
  };
}

describe("Unified Inbox pending triage buckets", () => {
  test("projects approvals, failed runs, sync conflicts, briefing failures, digests, and comment replies", async () => {
    const seed = buildInboxSeed();
    const screen = await renderMobileScreen(<InboxTabScreen />, {
      seedData: seed.seedData,
      seedOutboxRecords: seed.seedOutboxRecords,
    });
    activeScreen = screen;

    expect(screen.queryByTestId("inbox-seg-sync")).toBeNull();
    // Active sync conflict auto-routes opening Inbox into Pending so the conflict is immediately visible.
    await screen.waitFor(() => screen.queryByTestId("inbox-approval-thr_inbox_approval"));
    expect(screen.getByTestId("inbox-seg-pending").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("inbox-failed-thr_inbox_failed")).toBeTruthy();
    const briefingRow = screen.getByTestId("inbox-briefing-failed-brf_fail_inbox_1");
    expect(briefingRow).toBeTruthy();
    expect(briefingRow.textContent).not.toContain("Unhandled TypeError");
    expect(briefingRow.textContent).not.toContain("secret SQL trace");
    expect(briefingRow.textContent).not.toContain("worker.ts");
    expect(briefingRow.textContent).toContain(enUS.inbox.briefingFailedTitle);
    expect(screen.getByTestId("inbox-digest-doc_digest_1")).toBeTruthy();
    expect(screen.getByTestId("inbox-comment-cmt_reply_inbox_1")).toBeTruthy();
    expect(
      screen.getByTestId("inbox-conflict-sync:mut_conflict_inbox_1"),
    ).toBeTruthy();

    // Every Inbox row uses inset="screen" (18dp horizontal padding) so unreadDot never overlaps leading icons.
    expect(screen.getByTestId("inbox-digest-doc_digest_1").getAttribute("data-style")).toContain(
      '"paddingHorizontal":18',
    );
    expect(screen.getByTestId("inbox-comment-cmt_reply_inbox_1").getAttribute("data-style")).toContain(
      '"paddingHorizontal":18',
    );

    // Inline system issue chip routes straight to /settings/conflicts when only conflicts exist.
    const systemChip = await screen.waitFor(() => screen.queryByTestId("inbox-system-issues-btn"));
    await screen.press(systemChip);
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/settings/conflicts",
    });

    await screen.press(screen.getByTestId("inbox-seg-clips"));
    const clipRow = await screen.waitFor(() => screen.queryByTestId("inbox-row-doc_clip_1"));
    expect(clipRow.getAttribute("data-style")).toContain('"paddingHorizontal":18');
    // Explicit row action menu exists alongside swipe gestures.
    expect(screen.getByTestId("inbox-row-more-doc_clip_1")).toBeTruthy();

    await screen.press(screen.getByTestId("inbox-seg-pending"));
    await screen.waitFor(() => screen.queryByTestId("inbox-comment-cmt_reply_inbox_1"));

    await screen.press(screen.getByTestId("inbox-comment-cmt_reply_inbox_1"));
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/doc/doc_article_1?commentId=cmt_inbox_reply_1",
    });

    await screen.press(screen.getByTestId("inbox-conflict-sync:mut_conflict_inbox_1"));
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/settings/conflicts",
    });
  });

  test("supports inline approve/diff/undo for approvals and working digest undoBatch retry", async () => {
    const seed = buildInboxSeed();
    const screen = await renderMobileScreen(<InboxTabScreen />, {
      seedData: seed.seedData,
      seedOutboxRecords: seed.seedOutboxRecords,
    });
    activeScreen = screen;

    const diffBtn = await screen.waitFor(() =>
      screen.queryByTestId("inbox-diff-thr_inbox_approval"),
    );
    await screen.press(diffBtn);
    await screen.waitFor(() =>
      screen.queryByTestId("inbox-inline-diff-thr_inbox_approval"),
    );

    await screen.press(screen.getByTestId("inbox-approve-thr_inbox_approval"));
    await screen.waitFor(() => screen.queryByText(enUS.mobile.threads.approvalApplied));
    expect(
      screen.requests.some(
        (request) =>
          request.method === "POST" &&
          request.path === "/api/v1/thread-bindings/thr_inbox_approval/approve",
      ),
    ).toBe(true);

    const undoApproval = await screen.waitFor(() =>
      screen.queryByTestId("inbox-undo-approval-thr_inbox_approval"),
    );
    await screen.press(undoApproval);
    await screen.waitFor(() =>
      screen.queryByTestId("inbox-approve-thr_inbox_approval"),
    );
    expect(
      screen.requests.some(
        (request) =>
          request.method === "POST" &&
          request.path === "/api/v1/thread-bindings/thr_inbox_approval/undo-approval",
      ),
    ).toBe(true);

    await screen.press(screen.getByTestId("inbox-retry-thr_inbox_failed"));
    await screen.waitFor(() => screen.queryByText(enUS.mobile.threads.retrySuccess));
    expect(
      screen.requests.some(
        (request) =>
          request.method === "POST" &&
          request.path === "/api/v1/thread-bindings/thr_inbox_failed/retry",
      ),
    ).toBe(true);

    const undoDigest = await screen.waitFor(() =>
      screen.queryByTestId("inbox-undo-digest-doc_digest_1"),
    );
    await screen.press(undoDigest);
    await screen.waitFor(
      () => screen.queryByTestId("inbox-digest-doc_digest_1") === null,
    );
    expect(
      screen.requests.some(
        (request) =>
          request.method === "POST" &&
          request.path === "/api/v1/audit/batches/bat_brief_inbox_1/rollback",
      ),
    ).toBe(true);
  });
});

describe("Unified Inbox clips and snoozed triage", () => {
  test("snoozed items expose wake time and one-tap unsnooze with undo", async () => {
    const base = createMobileSeedState();
    const snoozedDoc = {
      ...base.documents[0]!,
      id: asDocumentId("doc_snoozed_inbox_1"),
      title: "Snoozed research note",
      spaceId: asSpaceId("spc_inbox"),
      triage: {
        archived: false,
        snoozedUntil: computeTomorrowMorningIso(),
        markedUnread: false,
        noteMarkdown: null,
      },
    };
    const showToastOrig = useAppStore.getState().showToast;
    const toastDurations: number[] = [];
    useAppStore.setState({
      showToast: (input, durationMs) => {
        toastDurations.push(durationMs ?? (input.onUndo || input.onAction ? 5000 : 2800));
        return showToastOrig(input, durationMs);
      },
    });
    try {
      const screen = await renderMobileScreen(<InboxTabScreen />, {
        seedData: {
          documents: [snoozedDoc, ...base.documents],
          threadBindings: [],
        },
      });
      activeScreen = screen;

      await screen.press(screen.getByTestId("inbox-seg-snoozed"));
      const row = await screen.waitFor(() =>
        screen.queryByTestId("inbox-row-doc_snoozed_inbox_1"),
      );
      const wakePrefix = enUS.mobile.inbox.snoozedUntil.split("{{")[0] ?? "";
      expect(row.textContent).toContain(wakePrefix);
      expect(row.textContent).toMatch(new RegExp(`${wakePrefix}.*\\d{1,2}:\\d{2}`));

      await screen.press(screen.getByTestId("inbox-unsnooze-doc_snoozed_inbox_1"));
      await screen.waitFor(() => screen.queryByText(enUS.inbox.wokenToast));
      expect(toastDurations).toContain(5000);
      expect(
        screen.seedState.documents.find((doc) => doc.id === "doc_snoozed_inbox_1")?.triage
          ?.snoozedUntil,
      ).toBeNull();

      await screen.press(screen.getByTestId("global-toast-undo-btn"));
      await screen.waitFor(
        () =>
          screen.seedState.documents.find((doc) => doc.id === "doc_snoozed_inbox_1")?.triage
            ?.snoozedUntil !== null,
      );
    } finally {
      useAppStore.setState({ showToast: showToastOrig });
    }
  });

  test("clip snooze from reader shows a 5-second undo toast and restores the previous deadline", async () => {
    const screen = await renderMobileScreen(<InboxTabScreen />);
    activeScreen = screen;

    await screen.press(screen.getByTestId("inbox-seg-clips"));
    const clipRow = await screen.waitFor(() =>
      screen.queryByTestId("inbox-row-doc_clip_1"),
    );
    await screen.press(clipRow);
    const laterBtn = await screen.waitFor(() =>
      screen.queryByTestId("clip-reader-later-btn"),
    );
    await screen.press(laterBtn);

    await screen.waitFor(() =>
      screen.queryByText(enUS.mobile.inbox.snoozedToast.replace("{{title}}", "React Native Performance Deep Dive")),
    );
    expect(
      screen.seedState.documents.find((doc) => doc.id === "doc_clip_1")?.triage?.snoozedUntil,
    ).not.toBeNull();

    await screen.press(screen.getByTestId("global-toast-undo-btn"));
    await screen.waitFor(
      () =>
        screen.seedState.documents.find((doc) => doc.id === "doc_clip_1")?.triage
          ?.snoozedUntil === null,
    );
  });
});

describe("Unified Inbox comment reply target navigation", () => {
  test("routes task and project comment replies to their canonical mobile destinations", async () => {
    const base = createMobileSeedState();
    const taskReply: InboxFeedCommentReplyItem = {
      ...makeCommentReply(),
      id: "cmt_reply_task_1",
      commentId: asEntityCommentId("cmt_inbox_task_reply_1"),
      targetType: "task",
      targetId: "tsk_inbox_reply_1",
      targetTitle: "Ship inbox triage",
    };
    const projectReply: InboxFeedCommentReplyItem = {
      ...makeCommentReply(),
      id: "cmt_reply_project_1",
      commentId: asEntityCommentId("cmt_inbox_project_reply_1"),
      targetType: "project",
      targetId: "prj_inbox_reply_1",
      targetTitle: "Mobile redesign",
    };
    const screen = await renderMobileScreen(<InboxTabScreen />, {
      routeParams: { tab: "pending" },
      seedData: {
        documents: base.documents,
        threadBindings: [],
        inboxFeedItems: [taskReply, projectReply],
      },
    });
    activeScreen = screen;

    await screen.press(
      await screen.waitFor(() => screen.queryByTestId("inbox-comment-cmt_reply_task_1")),
    );
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/task/tsk_inbox_reply_1?commentId=cmt_inbox_task_reply_1",
    });

    await screen.press(screen.getByTestId("inbox-comment-cmt_reply_project_1"));
    expect(screen.routerCalls).toContainEqual({
      method: "push",
      target: "/project/prj_inbox_reply_1",
    });
  });

  test("legacy ?tab=sync deep link redirects to /settings/sync and self-authored comments stay out of inbox", async () => {
    const base = createMobileSeedState();
    const viewerId = base.whoami.userId ?? "usr_owner_1";
    const selfReply: InboxFeedCommentReplyItem = {
      ...makeCommentReply(),
      id: "cmt_reply_self_1",
      commentId: asEntityCommentId("cmt_self_1"),
      authorId: viewerId,
      authorName: "Owner Self",
      bodyMarkdown: "My own note on this doc",
    };
    const otherReply: InboxFeedCommentReplyItem = {
      ...makeCommentReply(),
      id: "cmt_reply_other_1",
      commentId: asEntityCommentId("cmt_other_1"),
      authorId: "usr_collaborator_2",
      authorName: "usr_collaborator_2",
      bodyMarkdown: "Real teammate reply",
    };
    const screen = await renderMobileScreen(<InboxTabScreen />, {
      routeParams: { tab: "pending" },
      seedData: {
        documents: base.documents,
        threadBindings: [],
        inboxFeedItems: [selfReply, otherReply],
      },
    });
    activeScreen = screen;

    const otherRow = await screen.waitFor(() => screen.queryByTestId("inbox-comment-cmt_reply_other_1"));
    expect(screen.queryByTestId("inbox-comment-cmt_reply_self_1")).toBeNull();
    // Internal user ID in authorName is replaced with localized label.
    expect(otherRow.textContent).not.toContain("usr_collaborator_2");
    await screen.unmount();
    activeScreen = null;

    const syncScreen = await renderMobileScreen(<InboxTabScreen />, {
      routeParams: { tab: "sync" },
    });
    activeScreen = syncScreen;
    await syncScreen.waitFor(() =>
      syncScreen.routerCalls.some((c) => c.method === "replace" && c.target === "/settings/sync"),
    );
  });
});
