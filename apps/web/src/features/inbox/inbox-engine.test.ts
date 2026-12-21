import { describe, expect, test } from "bun:test";
import {
  asApprovalId,
  asAuditBatchId,
  asBriefingJobId,
  asBriefingRunId,
  asDocumentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
} from "@inkade/core";
import {
  buildUnifiedInboxEntries,
  countUnifiedInboxActive,
  countUnifiedInboxBadge,
  getDocInboxSnoozedUntil,
  isDocInboxUnread,
  isInboxArchivedDoc,
  reconcileUnreadDigestCount,
} from "./inbox-engine.ts";
import {
  isSystemInternalDocument,
  type AdeThreadBinding,
  type AgentBriefingRunRecord,
  type DocumentRecord,
} from "@inkade/core";

function makeDoc(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: asDocumentId("doc_1"),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_inbox"),
    kind: "clip",
    title: "Test Clip",
    slug: "test-clip",
    dailyDate: null,
    contentMarkdown: "Body",
    contentText: "Body",
    excerpt: "Body",
    tags: [],
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-11-24T08:00:00.000Z",
    updatedAt: "2026-11-24T09:00:00.000Z",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    trashGeneration: null,
    ...overrides,
  };
}

function makeBinding(overrides: Partial<AdeThreadBinding> = {}): AdeThreadBinding {
  return {
    id: asThreadBindingId("bnd_1"),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_inbox"),
    target: { entityType: "document", entityId: "doc_1" },
    targetTitle: "Test Clip",
    anchor: null,
    adeKind: "bb",
    externalWorkspaceId: null,
    externalThreadId: "thr_1",
    deepLink: null,
    title: "Thread 1",
    status: "queued",
    lastSummary: null,
    unreadResult: false,
    lastSyncedAt: "2026-11-24T10:00:00.000Z",
    createdAt: "2026-11-24T08:00:00.000Z",
    activities: [],
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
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

describe("inbox core unification", () => {
  test("aggregates 4 quiet buckets, keeps badge strictly to exceptions, and filters system docs", () => {
    const nowMs = Date.parse("2026-11-24T12:00:00.000Z");
    const docs: DocumentRecord[] = [
      makeDoc({ id: asDocumentId("doc_clip_active"), kind: "clip", title: "Clip Active" }),
      makeDoc({
        id: asDocumentId("doc_system_hidden"),
        spaceId: asSpaceId("spc_inbox"),
        kind: "outline",
        visibility: "system_hidden",
        title: "System Hidden Doc",
        slug: "system-hidden-doc",
        unreadAgentUpdate: true,
      }),
      makeDoc({
        id: asDocumentId("doc_clip_archived"),
        kind: "clip",
        triage: { archived: true, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
        title: "Clip Archived",
}),
      makeDoc({
        id: asDocumentId("doc_clip_snoozed"),
        kind: "clip",
        triage: { archived: false, snoozedUntil: "2026-11-24T18:00:00.000Z", markedUnread: false , noteMarkdown: null },
        title: "Clip Snoozed",
}),
      makeDoc({
        id: asDocumentId("doc_clip_expired_snooze"),
        kind: "clip",
        triage: { archived: false, snoozedUntil: "2026-11-24T10:00:00.000Z", markedUnread: true , noteMarkdown: null },
        title: "Clip Expired Snooze",
}),
      makeDoc({
        id: asDocumentId("doc_review"),
        spaceId: asSpaceId("spc_research"),
        kind: "article",
        unreadAgentUpdate: true,
        title: "Agent Digest Doc",
      }),
    ];

    expect(isSystemInternalDocument(docs[1]!)).toBe(true);
    expect(isSystemInternalDocument(docs[0]!)).toBe(false);

    const bindings: AdeThreadBinding[] = [
      makeBinding({
        id: asThreadBindingId("bnd_question"),
        target: { entityType: "document", entityId: "doc_review" },
        status: "waiting_input",
        pendingApproval: {
          id: asApprovalId("apr_1"),
          action: "Choose archive destination",
          risk: "medium",
          requestKind: "blocking_question",
          question: "Move deprecated notes to Archive or keep inline?",
          options: ["Archive", "Keep inline"],
        },
      }),
      makeBinding({
        id: asThreadBindingId("bnd_conflict_2"),
        target: { entityType: "document", entityId: "doc_review" },
        status: "running",
      }),
      makeBinding({
        id: asThreadBindingId("bnd_failed"),
        target: { entityType: "document", entityId: "doc_clip_active" },
        status: "failed",
        lastSummary: "Timeout",
      }),
    ];

    const batchId = asAuditBatchId("bat_digest_1");
    const result = buildUnifiedInboxEntries({
      docs,
      bindings,
      nowMs,
      docLatestBatchMap: {
        doc_review: { batchId, summary: "Updated synthesis section", createdAt: "2026-11-24T11:30:00.000Z" },
      },
    });

    expect(result.counts).toEqual({
      all: 6,
      exceptions: 3, // 1 blocking_question + 1 conflict + 1 failed
      digest: 1, // doc_review (system Tasks Inbox doc excluded)
      clips: 2, // doc_clip_active + doc_clip_expired_snooze (system Tasks Inbox doc excluded)
      snoozed: 1,
    });
    expect(result.active.map((i) => i.kind)).toEqual([
      "blocking_question",
      "conflict",
      "failed",
      "digest",
      "clip",
      "clip",
    ]);
    expect(result.active.some((i) => i.title === "System Hidden Doc")).toBe(false);
    expect(result.snoozed.map((i) => i.id)).toEqual(["clip:doc_clip_snoozed"]);
    expect(countUnifiedInboxActive({ docs, bindings, nowMs })).toBe(6);
    expect(countUnifiedInboxBadge({ docs, bindings, nowMs })).toBe(3);

    const digestEntry = result.active.find((i) => i.kind === "digest");
    expect(digestEntry?.kind === "digest" ? digestEntry.batchId : null).toBe(batchId);

    const expiredItem = result.active.find((i) => i.id === "clip:doc_clip_expired_snooze");
    expect(expiredItem?.unread).toBe(true);
    expect(expiredItem?.snoozedUntil).toBeNull();
  });

  test("reads document triage helpers from dedicated triage state", () => {
    const doc = makeDoc({
      triage: {
        archived: true,
        snoozedUntil: "2026-11-25T09:00:00.000Z",
        markedUnread: false,
        noteMarkdown: null,
      },
});
    expect(isInboxArchivedDoc(doc)).toBe(true);
    expect(isDocInboxUnread(doc)).toBe(false);
    expect(getDocInboxSnoozedUntil(doc)).toBe("2026-11-25T09:00:00.000Z");

    const plainDoc = makeDoc();
    expect(isInboxArchivedDoc(plainDoc)).toBe(false);
    expect(isDocInboxUnread(plainDoc)).toBe(false);
    expect(getDocInboxSnoozedUntil(plainDoc)).toBeNull();
  });

  test("routes failed briefing runs to exceptions and succeeded briefing writes to digest with batch attribution", () => {
    const nowMs = Date.parse("2026-11-26T08:00:00.000Z");
    const dailyDoc = makeDoc({
      id: asDocumentId("doc_daily_1"),
      spaceId: asSpaceId("spc_daily"),
      kind: "outline",
      title: "Daily · 2026-11-26",
      dailyDate: "2026-11-26",
      unreadAgentUpdate: true,
      updatedAt: "2026-11-26T07:31:00.000Z",
    });
    const batchId = asAuditBatchId("bat_briefing_1");
    const runs: AgentBriefingRunRecord[] = [
      {
        id: asBriefingRunId("brr_fail_1"),
        jobId: asBriefingJobId("brj_1"),
        jobName: "Morning Clips & RSS",
        workspaceId: asWorkspaceId("ws_1"),
        triggerKind: "schedule",
        status: "failed",
        batchId: null,
        documentId: null,
        summary: null,
        citations: [],
        errorMessage: "Provider 503 Service Unavailable",
        dismissedAt: null,
        durationMs: 42,
        startedAt: "2026-11-26T07:30:00.000Z",
        finishedAt: "2026-11-26T07:30:01.000Z",
      },
      {
        id: asBriefingRunId("brr_fail_dismissed"),
        jobId: asBriefingJobId("brj_1"),
        jobName: "Dismissed Briefing Failure",
        workspaceId: asWorkspaceId("ws_1"),
        triggerKind: "manual",
        status: "failed",
        batchId: null,
        documentId: null,
        summary: null,
        citations: [],
        errorMessage: "Old timeout",
        dismissedAt: "2026-11-26T07:35:00.000Z",
        durationMs: 12,
        startedAt: "2026-11-26T07:20:00.000Z",
        finishedAt: "2026-11-26T07:20:01.000Z",
      },
      {
        id: asBriefingRunId("brr_ok_1"),
        jobId: asBriefingJobId("brj_2"),
        jobName: "Daily Digest Briefing",
        workspaceId: asWorkspaceId("ws_1"),
        triggerKind: "manual",
        status: "succeeded",
        batchId,
        documentId: dailyDoc.id,
        summary: "Synthesized 3 clips with [1][2] citations",
        citations: [],
        errorMessage: null,
        dismissedAt: null,
        durationMs: 120,
        startedAt: "2026-11-26T07:31:00.000Z",
        finishedAt: "2026-11-26T07:31:02.000Z",
      },
    ];

    const result = buildUnifiedInboxEntries({
      docs: [dailyDoc],
      bindings: [],
      briefingRuns: runs,
      nowMs,
    });

    expect(result.counts).toEqual({
      all: 2,
      exceptions: 1,
      digest: 1,
      clips: 0,
      snoozed: 0,
    });
    expect(result.active[0]?.kind).toBe("briefing_failed");
    expect(result.active[0]?.subtitle).toContain("Provider 503");
    const digest = result.active[1];
    expect(digest?.kind).toBe("digest");
    expect(digest?.kind === "digest" ? digest.batchId : null).toBe(batchId);
    expect(countUnifiedInboxBadge({ docs: [dailyDoc], bindings: [], briefingRuns: runs, nowMs })).toBe(1);
  });

  test("surfaces finished runs with their agent batch and derives stalled, stuck and quiet attention", () => {
    const nowMs = Date.parse("2026-11-24T12:00:00.000Z");
    const docOf = (suffix: string) =>
      makeDoc({ id: asDocumentId(`doc_${suffix}`), kind: "article", title: `Work ${suffix}` });
    const doneDoc = docOf("done");
    const stalledDoc = docOf("stalled");
    const stuckDoc = docOf("stuck");
    const quietDoc = docOf("quiet");
    const batchId = asAuditBatchId("bat_work_1");
    const bindings: AdeThreadBinding[] = [
      makeBinding({
        id: asThreadBindingId("bnd_done"),
        target: { entityType: "document", entityId: doneDoc.id },
        status: "completed",
        unreadResult: true,
        createdAt: "2026-11-24T09:00:00.000Z",
        lastSyncedAt: "2026-11-24T11:00:00.000Z",
      }),
      makeBinding({
        id: asThreadBindingId("bnd_stalled"),
        target: { entityType: "document", entityId: stalledDoc.id },
        status: "running",
        runningSince: "2026-11-24T10:30:00.000Z",
        createdAt: "2026-11-24T10:00:00.000Z",
        lastSyncedAt: "2026-11-24T10:30:00.000Z",
      }),
      makeBinding({
        id: asThreadBindingId("bnd_stuck"),
        target: { entityType: "document", entityId: stuckDoc.id },
        status: "waiting_input",
        createdAt: "2026-11-24T07:00:00.000Z",
        lastSyncedAt: "2026-11-24T07:00:00.000Z",
      }),
      makeBinding({
        id: asThreadBindingId("bnd_quiet"),
        target: { entityType: "document", entityId: quietDoc.id },
        status: "queued",
        createdAt: "2026-11-10T07:00:00.000Z",
        lastSyncedAt: "2026-11-10T07:00:00.000Z",
      }),
    ];

    const options = {
      docs: [doneDoc, stalledDoc, stuckDoc, quietDoc],
      bindings,
      nowMs,
      docLatestBatchMap: {
        [doneDoc.id]: {
          batchId,
          summary: "Rewrote the intro",
          createdAt: "2026-11-24T10:00:00.000Z",
        },
      },
    };
    const result = buildUnifiedInboxEntries(options);

    const done = result.active.find((entry) => entry.kind === "completed");
    expect(done?.id).toBe("done:bnd_done");
    expect(done?.kind === "completed" ? done.evidence?.batchId : null).toBe(batchId);

    const reasons = result.active
      .filter((entry) => entry.kind === "attention")
      .map((entry) => (entry.kind === "attention" ? entry.attentionReason : null))
      .sort();
    expect(reasons).toEqual(["quiet", "stalled", "stuck"]);
    expect(result.counts.exceptions).toBe(4);
    expect(countUnifiedInboxBadge(options)).toBe(4);
  });

  test("does not duplicate a recently approved thread binding when it later fails or completes", () => {
    const failedAfterApproval = makeBinding({
      id: asThreadBindingId("bnd_apr_fail"),
      target: { entityType: "document", entityId: "doc_1" },
      status: "failed",
      lastSummary: "Worker crashed after approval",
      pendingApproval: {
        id: asApprovalId("apr_fail"),
        action: "Apply refactor",
        risk: "medium",
        requestKind: "blocking_question",
        question: "Proceed?",
        decision: "approved",
        decidedAt: "2026-11-24T09:30:00.000Z",
      },
    });
    const completedAfterApproval = makeBinding({
      id: asThreadBindingId("bnd_apr_done"),
      target: { entityType: "document", entityId: "doc_2" },
      status: "completed",
      unreadResult: true,
      lastSummary: "Completed cleanly",
      pendingApproval: {
        id: asApprovalId("apr_done"),
        action: "Summarize",
        risk: "low",
        requestKind: "blocking_question",
        question: "Summarize?",
        decision: "approved",
        decidedAt: "2026-11-24T09:40:00.000Z",
      },
    });
    const runningAfterApproval = makeBinding({
      id: asThreadBindingId("bnd_apr_running"),
      target: { entityType: "document", entityId: "doc_3" },
      status: "running",
      pendingApproval: {
        id: asApprovalId("apr_run"),
        action: "Edit section",
        risk: "low",
        requestKind: "blocking_question",
        question: "Edit?",
        decision: "approved",
        decidedAt: "2026-11-24T09:50:00.000Z",
      },
    });

    const recentApprovalIds = new Set<string>([
      failedAfterApproval.id,
      completedAfterApproval.id,
      runningAfterApproval.id,
    ]);

    const result = buildUnifiedInboxEntries({
      docs: [
        makeDoc({ id: asDocumentId("doc_1"), spaceId: asSpaceId("spc_research"), kind: "article" }),
        makeDoc({ id: asDocumentId("doc_2"), spaceId: asSpaceId("spc_research"), kind: "article" }),
        makeDoc({ id: asDocumentId("doc_3"), spaceId: asSpaceId("spc_research"), kind: "article" }),
      ],
      bindings: [failedAfterApproval, completedAfterApproval, runningAfterApproval],
      recentApprovalIds,
      nowMs: Date.parse("2026-11-24T10:00:00.000Z"),
    });

    const failIds = result.active.filter((e) => e.id.includes("bnd_apr_fail")).map((e) => e.id);
    const doneIds = result.active.filter((e) => e.id.includes("bnd_apr_done")).map((e) => e.id);
    const runIds = result.active.filter((e) => e.id.includes("bnd_apr_running")).map((e) => e.id);

    expect(failIds).toEqual(["fail:bnd_apr_fail"]);
    expect(doneIds).toEqual(["done:bnd_apr_done"]);
    expect(runIds).toEqual(["apr:bnd_apr_running"]);
    expect(result.counts.exceptions).toBe(3);
  });

  test("reconciles the unread digest count against the server summary minus snoozed digests", () => {
    // Client model only sees its loaded page; the server count wins when it is larger.
    expect(
      reconcileUnreadDigestCount({
        rawDigestCount: 0,
        snoozedDigestCount: 0,
        serverUnreadDigest: 12,
      }),
    ).toBe(12);

    // Snoozed digests are excluded from both sides.
    expect(
      reconcileUnreadDigestCount({
        rawDigestCount: 3,
        snoozedDigestCount: 2,
        serverUnreadDigest: 5,
      }),
    ).toBe(3);

    // Never go below the client-visible count (server lag), never negative.
    expect(
      reconcileUnreadDigestCount({
        rawDigestCount: 4,
        snoozedDigestCount: 9,
        serverUnreadDigest: 2,
      }),
    ).toBe(4);

    // Without a server summary the raw count is used unchanged.
    expect(
      reconcileUnreadDigestCount({
        rawDigestCount: 7,
        snoozedDigestCount: 1,
        serverUnreadDigest: undefined,
      }),
    ).toBe(7);
  });

  test("derives non-doc thread exception unread state from server AdeThreadBinding.unreadResult", () => {
    const nowMs = Date.parse("2026-11-24T12:00:00.000Z");
    const doc = makeDoc({ id: asDocumentId("doc_srv_unread"), kind: "article" });
    const conflictDoc = makeDoc({ id: asDocumentId("doc_srv_conflict"), kind: "article" });
    const bindings: AdeThreadBinding[] = [
      makeBinding({
        id: asThreadBindingId("bnd_q_read"),
        target: { entityType: "document", entityId: doc.id },
        status: "waiting_input",
        unreadResult: false,
        pendingApproval: {
          id: asApprovalId("apr_r"),
          action: "Proceed",
          risk: "low",
          requestKind: "blocking_question",
          question: "Continue?",
        },
      }),
      makeBinding({
        id: asThreadBindingId("bnd_fail_unread"),
        target: { entityType: "document", entityId: doc.id },
        status: "failed",
        unreadResult: true,
        lastSummary: "Errored",
      }),
      makeBinding({
        id: asThreadBindingId("bnd_cfl_1"),
        target: { entityType: "document", entityId: conflictDoc.id },
        status: "running",
        unreadResult: false,
      }),
      makeBinding({
        id: asThreadBindingId("bnd_cfl_2"),
        target: { entityType: "document", entityId: conflictDoc.id },
        status: "running",
        unreadResult: true,
      }),
    ];
    const res = buildUnifiedInboxEntries({ docs: [doc, conflictDoc], bindings, nowMs });
    expect(res.active.find((e) => e.id === "apr:bnd_q_read")?.unread).toBe(false);
    expect(res.active.find((e) => e.id === "fail:bnd_fail_unread")?.unread).toBe(true);
    expect(res.active.find((e) => e.kind === "conflict")?.unread).toBe(true);
  });
});
