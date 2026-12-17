import { describe, expect, it } from "bun:test";
import {
  asApprovalId,
  asBriefingJobId,
  asBriefingRunId,
  asDocumentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AgentBriefingRunRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { makeTestBinding, makeTestDoc } from "../../test-utils/factories.ts";
import { buildBriefingJobPayload, createEmptyBriefingDraft } from "./briefing-draft.ts";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";
import {
  INBOX_KIND_META,
  getInboxItemKindLabel,
  getInboxItemSubtitle,
  getInboxQueueDotClassName,
  isArchivableBindingInboxItem,
  isBindingBackedInboxItem,
  isDocBackedInboxItem,
  isExceptionInboxItem,
  isSystemInboxItem,
} from "./inbox-kind-registry.ts";
import { toInboxQueueRowViewModel } from "./inbox-presenter.ts";

describe("inbox-kind-registry & inbox-presenter", () => {
  const t = ((key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key) as unknown as ReturnType<
    typeof useInkadeTranslation
  >["t"];

  it("classifies all 8 UnifiedInboxKind variants consistently across buckets and type guards", () => {
    const docClip = makeTestDoc({
      id: asDocumentId("doc_clip"),
      kind: "clip",
      title: "Clipped Article",
      sourceUrl: "https://example.com/post",
      sourceMeta: { faviconUrl: "https://example.com/favicon.ico" },
      tags: ["reading"],
    });
    const docDigest = makeTestDoc({
      id: asDocumentId("doc_digest"),
      kind: "article",
      title: "Agent Digest",
      unreadAgentUpdate: true,
    });
    const binding = makeTestBinding({
      id: asThreadBindingId("bnd_1"),
      target: { entityType: "document", entityId: docDigest.id },
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_1"),
        action: "Edit file",
        risk: "high",
        urgency: "high",
        expiresAt: null,
      },
    });
    const run: AgentBriefingRunRecord = {
      id: asBriefingRunId("brf_1"),
      workspaceId: asWorkspaceId("ws_1"),
      jobId: asBriefingJobId("job_1"),
      jobName: "Morning Brief",
      status: "failed",
      triggerKind: "schedule",
      startedAt: "2026-12-04T07:00:00.000Z",
      finishedAt: "2026-12-04T07:01:00.000Z",
      durationMs: 60_000,
      documentId: null,
      batchId: null,
      summary: null,
      citations: [],
      errorMessage: "Timeout",
      dismissedAt: null,
    };

    const entries: readonly UnifiedInboxEntry[] = [
      {
        id: "blk:bnd_1",
        kind: "blocking_question",
        bucket: "exceptions",
        priority: 0,
        sortAt: "2026-12-04T10:00:00Z",
        title: "Need approval",
        subtitle: "Approve change",
        unread: true,
        snoozedUntil: null,
        binding,
      },
      {
        id: "cfl:doc_digest:root",
        kind: "conflict",
        bucket: "exceptions",
        priority: 1,
        sortAt: "2026-12-04T09:00:00Z",
        title: "Conflict",
        subtitle: "Two writers",
        unread: true,
        snoozedUntil: null,
        conflict: {
          entityKey: `document:${docDigest.id}`,
          scope: "document",
          target: { entityType: "document", entityId: docDigest.id },
          nodeId: null,
          reason: "overlap",
          bindingIds: [binding.id],
          bindings: [binding],
        },
      },
      {
        id: "fail:bnd_1",
        kind: "failed",
        bucket: "exceptions",
        priority: 2,
        sortAt: "2026-12-04T08:00:00Z",
        title: "Failed",
        subtitle: "Exit 1",
        unread: true,
        snoozedUntil: null,
        binding,
      },
      {
        id: "brf:brf_1",
        kind: "briefing_failed",
        bucket: "exceptions",
        priority: 2,
        sortAt: "2026-12-04T07:00:00Z",
        title: "Morning Brief",
        subtitle: "",
        unread: true,
        snoozedUntil: null,
        briefingRun: run,
      },
      {
        id: "cmp:bnd_1",
        kind: "completed",
        bucket: "exceptions",
        priority: 3,
        sortAt: "2026-12-04T06:00:00Z",
        title: "Completed",
        subtitle: "Done",
        unread: false,
        snoozedUntil: null,
        binding,
        evidence: null,
      },
      {
        id: "att:bnd_1",
        kind: "attention",
        bucket: "exceptions",
        priority: 3,
        sortAt: "2026-12-04T05:00:00Z",
        title: "Stalled",
        subtitle: "Idle",
        unread: false,
        snoozedUntil: null,
        binding,
        attentionReason: "stalled",
      },
      {
        id: "rev:doc_digest",
        kind: "digest",
        bucket: "digest",
        priority: 3,
        sortAt: "2026-12-04T04:00:00Z",
        title: "Digest",
        subtitle: "Briefing summary",
        unread: true,
        snoozedUntil: null,
        doc: docDigest,
        batchId: null,
        batchSummary: null,
      },
      {
        id: "clip:doc_clip",
        kind: "clip",
        bucket: "clips",
        priority: 4,
        sortAt: "2026-12-04T03:00:00Z",
        title: "Clipped",
        subtitle: "Excerpt",
        unread: false,
        snoozedUntil: null,
        doc: docClip,
      },
    ];

    for (const entry of entries) {
      expect(INBOX_KIND_META[entry.kind].bucket).toBe(entry.bucket);
      expect(getInboxItemKindLabel(entry, t).length).toBeGreaterThan(0);
      expect(getInboxQueueDotClassName(entry).length).toBeGreaterThan(0);
    }

    expect(entries.filter(isExceptionInboxItem).map((e) => e.kind)).toEqual([
      "blocking_question",
      "conflict",
      "failed",
      "briefing_failed",
      "completed",
      "attention",
    ]);
    expect(entries.filter(isSystemInboxItem).map((e) => e.kind)).toEqual([
      "conflict",
      "failed",
      "briefing_failed",
      "attention",
    ]);
    expect(entries.filter(isDocBackedInboxItem).map((e) => e.kind)).toEqual(["digest", "clip"]);
    expect(entries.filter(isBindingBackedInboxItem).map((e) => e.kind)).toEqual([
      "blocking_question",
      "failed",
      "completed",
      "attention",
    ]);
    expect(entries.filter(isArchivableBindingInboxItem).map((e) => e.kind)).toEqual([
      "failed",
      "completed",
      "attention",
    ]);
    expect(getInboxItemSubtitle(entries[3]!, t)).toBe("inbox.briefingFailedTitle");
    expect(getInboxQueueDotClassName(entries[0]!)).toBe("bg-destructive");

    const clipVm = toInboxQueueRowViewModel(entries[7]!, t);
    expect(clipVm.domain).toBe("example.com");
    expect(clipVm.faviconUrl).toBe("https://example.com/favicon.ico");
    expect(clipVm.tags).toEqual(["reading"]);
    expect(clipVm.kindLabel).toBe("inbox.kindClip");
  });

  it("normalizes briefing tags through shared parseTagListInput", () => {
    const draft = {
      ...createEmptyBriefingDraft(asSpaceId("spc_res")),
      tagsText: " #daily , release-notes, #daily, ,ops ",
    };
    const payload = buildBriefingJobPayload(draft, asSpaceId("spc_res"));
    expect(payload.target.tags).toEqual(["daily", "release-notes", "ops"]);
  });

  it("keeps empty sourceSpaceIds empty instead of widening to wildcard '*'", () => {
    const draft = {
      ...createEmptyBriefingDraft(asSpaceId("spc_res")),
      sourceAllSpaces: false,
      sourceSpaceIds: [],
    };
    const payload = buildBriefingJobPayload(draft, asSpaceId("spc_res"));
    expect(payload.sources.spaceIds).toEqual([]);
  });
});
