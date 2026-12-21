import { describe, expect, it } from "bun:test";
import {
  asEntityCommentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type EntityCommentRecord,
} from "@inkade/core";
import {
  computeMarginaliaLayout,
  DocumentCanvasFrame,
  estimateMarginaliaCardHeight,
  filterMarginaliaComments,
  formatCommentsSourcedMarkdown,
  formatThreadReceiptInfo,
  MarginaliaOverlay,
  matchHighlightAnchor,
  partitionMarginaliaComments,
  resolveCommentBinding,
  resolveMarginaliaCollisions,
} from "./index.ts";
import { initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installEditorDomEnv } from "../test-utils/dom-env.ts";

describe("MarginaliaOverlay anchor & layout helpers", () => {
  it("matches exact quotes and disambiguates duplicate quotes via prefix/suffix context", () => {
    const doc = [
      "First section discusses alpha stability in detail.",
      "Second section discusses alpha stability under load.",
    ].join("\n\n");

    const secondMatch = matchHighlightAnchor(doc, {
      quote: "alpha stability",
      prefixContext: "Second section discusses ",
      suffixContext: " under load.",
    });

    expect(secondMatch).not.toBeNull();
    expect(secondMatch?.exact).toBe(true);
    expect(doc.slice(secondMatch!.start, secondMatch!.end)).toBe("alpha stability");
    expect(secondMatch!.start).toBeGreaterThan(doc.indexOf("Second section"));
  });

  it("matches across whitespace drift and minor casing changes", () => {
    const doc = "Inkade keeps   clean\nMarkdown for every report.";
    const match = matchHighlightAnchor(doc, {
      quote: "clean markdown for every",
      prefixContext: "keeps",
      suffixContext: "report.",
    });

    expect(match).not.toBeNull();
    expect(match?.exact).toBe(false);
    expect(doc.slice(match!.start, match!.end)).toBe("clean\nMarkdown for every");
  });

  it("returns null when quote cannot be anchored", () => {
    const match = matchHighlightAnchor("Completely different paragraph.", {
      quote: "Non-existent sentence",
    });
    expect(match).toBeNull();
  });

  it("resolves vertical collisions for right-rail marginalia cards without overlaps", () => {
    const laidOut = resolveMarginaliaCollisions(
      [
        { id: "c2", idealTop: 110, estimatedHeight: 90 },
        { id: "c1", idealTop: 100, estimatedHeight: 100 },
        { id: "c3", idealTop: 400, estimatedHeight: 80 },
      ],
      12,
    );

    expect(laidOut.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
    expect(laidOut[0]?.top).toBe(100);
    expect(laidOut[1]?.top).toBe(212);
    expect(laidOut[2]?.top).toBe(400);
  });
});

function makeComment(
  id: string,
  overrides: Partial<EntityCommentRecord> = {},
): EntityCommentRecord {
  const now = "2026-11-26T00:00:00.000Z";
  return {
    id: asEntityCommentId(id),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_default"),
    targetType: "document",
    targetId: "doc_1",
    parentId: null,
    anchorKind: "text_quote",
    color: "amber",
    anchor: {
      quote: "Quote",
      prefixContext: "",
      suffixContext: "",
    },
    bodyMarkdown: "Initial note",
    status: "open",
    trustTier: "owner_authored",
    authorType: "human",
    authorId: "usr_1",
    authorName: "Euan",
    bindingId: null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...overrides,
  };
}

function makeBinding(
  id: string,
  status: AdeThreadBinding["status"],
  title: string,
): AdeThreadBinding {
  const now = "2026-11-26T00:00:00.000Z";
  return {
    id: asThreadBindingId(id),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_default"),
    target: { entityType: "document", entityId: "doc_1" },
    anchor: null,
    adeKind: "codex",
    externalWorkspaceId: null,
    externalThreadId: `ext_${id}`,
    deepLink: null,
    title,
    status,
    lastSummary: null,
    unreadResult: false,
    lastSyncedAt: now,
    createdAt: now,
    activities: [],
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
    targetTitle: null,
    createdByTokenId: null,
    tokenScopeSummary: null,
    runningSince: null,
    parentBindingId: null,
    progressSteps: [],
    pendingApproval: null,
    steeringQueue: [],
  };
}

function makeReply(id: string, parentId: string, sentToAgentAt: string | null = null): EntityCommentRecord {
  return makeComment(id, {
    parentId: asEntityCommentId(parentId),
    anchorKind: "entity",
    anchor: null,
    bodyMarkdown: "Follow up on this section",
    sentToAgentAt,
  });
}

describe("EntityComment marginalia helpers", () => {
  it("filters comments by status (open, resolved, all)", () => {
    const openCmt = makeComment("cmt_open", { status: "open" });
    const resolvedCmt = makeComment("cmt_done", {
      status: "resolved",
      resolvedAt: "2026-11-26T01:00:00.000Z",
      resolvedByType: "agent",
    });

    expect(filterMarginaliaComments([openCmt, resolvedCmt], "open")).toEqual([openCmt]);
    expect(filterMarginaliaComments([openCmt, resolvedCmt], "resolved")).toEqual([resolvedCmt]);
    expect(filterMarginaliaComments([openCmt, resolvedCmt], "all")).toHaveLength(2);
  });

  it("resolves comment bindings preferring active direct link then active fallback", () => {
    const archived = makeBinding("thr_arch", "archived", "Archived");
    const running = makeBinding("thr_run", "running", "Active Runner");
    const queued = makeBinding("thr_q", "queued", "Queued Worker");

    const directCmt = makeComment("cmt_1", { bindingId: queued.id });
    expect(resolveCommentBinding(directCmt, [archived, running, queued])?.id).toBe(queued.id);

    const staleCmt = makeComment("cmt_2", { bindingId: archived.id });
    expect(resolveCommentBinding(staleCmt, [archived, running])?.id).toBe(running.id);
    expect(resolveCommentBinding(staleCmt, [archived])).toBeNull();
  });

  it("estimates compact height for resolved cards and expanded height for threaded open cards", () => {
    const resolvedCmt = makeComment("cmt_res", { status: "resolved" });
    const openCmt = makeComment("cmt_open", { bodyMarkdown: "Review equation" });
    const replies = [makeReply("cmt_r1", openCmt.id), makeReply("cmt_r2", openCmt.id)];

    expect(estimateMarginaliaCardHeight(resolvedCmt, replies)).toBe(76);
    expect(estimateMarginaliaCardHeight(openCmt, replies)).toBe(124 + 44 + 2 * 46);
  });

  it("formats wake delivery receipt summaries for live receipts and persisted history", () => {
    const cmt = makeComment("cmt_1");
    const binding = makeBinding("thr_1", "running", "Codex Reviewer");

    expect(
      formatThreadReceiptInfo({
        comment: cmt,
        replies: [],
        receipt: { deliveryTarget: "unowned" },
      }),
    ).toEqual({ kind: "unowned" });

    expect(
      formatThreadReceiptInfo({
        comment: cmt,
        replies: [],
        receipt: { deliveryTarget: "bound_session", wakeStatus: "pending" },
      }),
    ).toEqual({ kind: "queued" });

    expect(
      formatThreadReceiptInfo({
        comment: cmt,
        replies: [],
        receipt: { deliveryTarget: "bridge_session", wakeStatus: "claimed", agentLabel: "Claude Code" },
      }),
    ).toEqual({ kind: "woke", targetLabel: "Claude Code" });

    expect(
      formatThreadReceiptInfo({
        comment: cmt,
        replies: [makeReply("cmt_r1", cmt.id, "2026-11-26T00:05:00.000Z")],
        bindings: [binding],
      }),
    ).toEqual({ kind: "woke", targetLabel: "Codex Reviewer" });

    expect(
      formatThreadReceiptInfo({
        comment: cmt,
        replies: [makeReply("cmt_r1", cmt.id, "2026-11-26T00:05:00.000Z")],
        bindings: [],
      }),
    ).toEqual({ kind: "sent" });
  });

  it("renders inline mobile marginalia with single-column containment and long-token wrapping", () => {
    initInkadeI18n("en-US");
    const longTokenCmt = makeComment("cmt_wrap", {
      anchor: { quote: "super_long_identifier_without_spaces_1234567890_abcdefg" },
      bodyMarkdown: "Check `super_long_code_span_without_spaces_999999999` wrapping",
    });
    const overlayNode = React.createElement(MarginaliaOverlay, {
      comments: [longTokenCmt],
      anchorPositions: [],
      repliesByCommentId: {
        [longTokenCmt.id]: [
          {
            ...makeReply("cmt_wrap_r1", longTokenCmt.id, "2026-11-26T00:10:00.000Z"),
            bodyMarkdown: "Long URL https://example.com/very/long/unbroken/path/segment/test",
          },
        ],
      },
      mode: "inline",
    });
    const html = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: overlayNode,
      }),
    );
    expect(html).toContain("grid-cols-1");
    expect(html).toContain("min-w-0");
    expect(html).toContain("[overflow-wrap:anywhere]");
    expect(html).toContain("truncate");
    expect(html).toContain("border-border/80");
    expect(html).not.toContain("ring-2 ring-primary/40");
  });

  it("partitions anchorKind=entity discussions out of anchored rail and orphanComments", () => {
    const docDiscussion = makeComment("cmt_doc", {
      anchorKind: "entity",
      anchor: null,
      bodyMarkdown: "Whole document feedback",
    });
    const orphanQuote = makeComment("cmt_orphan", {
      anchorKind: "text_quote",
      anchor: { quote: "Vanished paragraph" },
    });

    const partitioned = partitionMarginaliaComments([docDiscussion, orphanQuote]);
    expect(partitioned.entityDiscussions).toEqual([docDiscussion]);
    expect(partitioned.anchoredComments).toEqual([orphanQuote]);

    const layout = computeMarginaliaLayout({
      filteredComments: [docDiscussion, orphanQuote],
      anchoredBindings: [],
      anchorPositions: [],
      repliesByCommentId: {},
      measuredHeights: {},
      hasReplyForm: true,
      deliveryReceipts: {},
      bindings: [],
    });
    expect(layout.orphanComments.map((c) => c.id)).toEqual([orphanQuote.id]);
    expect(layout.anchoredCards).toHaveLength(0);
  });

  it("locks activeId to idealTop and nudges neighbors bidirectionally without overlap", () => {
    const laidOut = resolveMarginaliaCollisions(
      [
        { id: "c1", idealTop: 180, estimatedHeight: 84 },
        { id: "c2", idealTop: 220, estimatedHeight: 190 },
        { id: "c3", idealTop: 260, estimatedHeight: 84 },
      ],
      { gap: 10, activeId: "c2" },
    );

    expect(laidOut.map((item) => item.id)).toEqual(["c1", "c2", "c3"]);
    expect(laidOut[1]?.top).toBe(220);
    expect(laidOut[0]?.top).toBe(126);
    expect(laidOut[2]?.top).toBe(420);
  });

  it("keeps folded resting card height compact without reserving 104px reply box", () => {
    const openCmt = makeComment("cmt_open", { bodyMarkdown: "Concise note" });
    const replies = [makeReply("cmt_r1", openCmt.id), makeReply("cmt_r2", openCmt.id)];
    const foldedHeight = estimateMarginaliaCardHeight(openCmt, replies, {
      isExpanded: false,
      hasReplyForm: false,
      ignoreBoilerplateNote: true,
    });
    const expandedHeight = estimateMarginaliaCardHeight(openCmt, replies, {
      isExpanded: true,
      hasReplyForm: true,
      ignoreBoilerplateNote: true,
    });
    expect(foldedHeight).toBeLessThanOrEqual(108);
    expect(expandedHeight - foldedHeight).toBeGreaterThanOrEqual(104);
  });

  it("renders DocumentCanvasFrame with 3-track grid classes and data attributes", () => {
    const html = renderToStaticMarkup(
      React.createElement(DocumentCanvasFrame, {
        measure: "72ch",
        hasMarginRail: true,
        header: React.createElement("div", null, "Hero"),
        marginRail: React.createElement("div", null, "Rail"),
        children: React.createElement("div", null, "Prose"),
      }),
    );
    expect(html).toContain('data-slot="document-canvas"');
    expect(html).toContain('data-doc-measure="72ch"');
    expect(html).toContain('data-has-margin-rail="true"');
    expect(html).toContain("inkade-doc-canvas-grid");
    expect(html).toContain("inkade-doc-canvas-main");
    expect(html).toContain("inkade-doc-canvas-rail");
  });

  it("enforces measure-qualified rail thresholds and treats measuredWidth=0 as hidden while keeping SSR null eligible", () => {
    const env = { width: 0 };
    const domEnv = installEditorDomEnv({ locale: "en-US" });
    Object.defineProperty(domEnv.window.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value() {
        return { left: 0, top: 0, right: env.width, bottom: 600, width: env.width, height: 600, x: 0, y: 0, toJSON() {} };
      },
    });
    const root = createRoot(domEnv.container);
    const seenFits: boolean[] = [];

    const renderFrame = (measure: "65ch" | "72ch" | "88ch" | "full", width: number) => {
      env.width = width;
      act(() => {
        root.render(
          React.createElement(DocumentCanvasFrame, {
            key: `${measure}:${width}`,
            measure,
            hasMarginRail: true,
            onMarginRailFitChange: (fits: boolean) => seenFits.push(fits),
            marginRail: React.createElement("div", null, "Rail"),
            children: React.createElement("div", null, "Prose"),
          }),
        );
      });
      return domEnv.container.querySelector('[data-slot="document-canvas"]')?.getAttribute("data-has-margin-rail");
    };

    try {
      expect(renderFrame("72ch", 0)).toBe("false");
      expect(domEnv.container.querySelector('[data-testid="document-canvas-margin-rail"]')).toBeNull();
      expect(renderFrame("65ch", 1055)).toBe("false");
      expect(renderFrame("65ch", 1056)).toBe("true");
      expect(renderFrame("72ch", 1151)).toBe("false");
      expect(renderFrame("72ch", 1152)).toBe("true");
      expect(renderFrame("88ch", 1319)).toBe("false");
      expect(renderFrame("88ch", 1320)).toBe("true");
      expect(renderFrame("full", 1600)).toBe("false");
      expect(seenFits[seenFits.length - 1]).toBe(false);
    } finally {
      act(() => root.unmount());
      domEnv.cleanup();
    }
  });

  it("renders convert-to-task actions and live linked task checkboxes on comment cards", () => {
    initInkadeI18n("en-US");
    const comment = makeComment("cmt_task_link", {
      anchor: { quote: "Actionable comment quote" },
      bodyMarkdown: "Follow up on sync protocol",
    });
    const overlayNode = React.createElement(MarginaliaOverlay, {
      comments: [comment],
      anchorPositions: [
        {
          kind: "comment",
          id: comment.id,
          top: 40,
        },
      ],
      onConvertToTask: () => undefined,
      onToggleLinkedTask: () => undefined,
      linkedTasksByCommentId: {
        [comment.id]: [
          { id: "tsk_1", title: "Audit sync push path", completed: false },
          { id: "tsk_2", title: "Ship Wave 3B badge", completed: true },
        ],
      },
      mode: "inline",
    });
    const html = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: overlayNode,
      }),
    );
    expect(html).toContain(`data-testid="marginalia-convert-task-${comment.id}"`);
    expect(html).not.toContain(`data-testid="marginalia-footer-convert-task-${comment.id}"`);
    expect(html).toContain(`data-testid="marginalia-linked-tasks-${comment.id}"`);
    expect(html).toContain('data-slot="marginalia-card-actions"');
    expect(html).toContain('aria-label="Convert to task"');
    expect(html).toMatch(
      new RegExp(
        `data-slot="marginalia-card-actions"[\\s\\S]*data-testid="marginalia-convert-task-${comment.id}"[\\s\\S]*<svg`,
      ),
    );
    expect(html).not.toContain("md:hidden");
    expect(html).toContain("Audit sync push path");
    expect(html).toContain("Ship Wave 3B badge");
  });

  it("formats sourced highlight markdown with blockquote backlinks and separated personal notes", () => {
    initInkadeI18n("en-US");
    const sourced = makeComment("cmt_sourced", {
      anchor: { quote: "Ship small, reversible steps", headingSlug: "rollout" },
      bodyMarkdown: "Keep the rollout boring",
    });
    const markdown = formatCommentsSourcedMarkdown({
      items: [{ comment: sourced, targetTitle: "Architecture Spec" }],
    });
    expect(markdown).toBe(
      "> Ship small, reversible steps ([[Architecture Spec#rollout]])\n\nKeep the rollout boring",
    );
  });

  it("consumes shared editing state and per-comment drafts without local overwrite slots", () => {
    initInkadeI18n("en-US");
    const comment = makeComment("cmt_shared_draft", {
      anchor: { quote: "Shared draft quote" },
      bodyMarkdown: "Original body",
    });
    const TestComposer = ({ value }: { readonly value: string }): React.ReactElement =>
      React.createElement("span", null, value);
    const html = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(MarginaliaOverlay, {
          comments: [comment],
          anchorPositions: [{ kind: "comment", id: comment.id, top: 20 }],
          ComposerSlot: TestComposer,
          mode: "rail",
          editingCommentId: comment.id,
          onEditingCommentChange: () => undefined,
          expandedIds: new Set([comment.id]),
          onToggleExpandedId: () => undefined,
          bodyDraftsById: { [comment.id]: "Unsent shared body draft" },
          onBodyDraftChange: () => undefined,
          replyDraftsById: { [comment.id]: "Unsent shared reply draft" },
          onReplyDraftChange: () => undefined,
          onUpdateComment: () => undefined,
          onAddComment: () => undefined,
        }),
      }),
    );
    expect(html).toContain("Unsent shared body draft");
    expect(html).toContain("Unsent shared reply draft");
  });

  it("uses the shared status filter to narrow rail counts", () => {
    initInkadeI18n("en-US");
    const open = makeComment("cmt_filter_open", {
      anchor: { quote: "Open quote" },
      bodyMarkdown: "Open note",
    });
    const resolved = makeComment("cmt_filter_resolved", {
      status: "resolved",
      resolvedAt: "2026-11-26T01:00:00.000Z",
      anchor: { quote: "Resolved quote" },
      bodyMarkdown: "Resolved note",
    });
    const html = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(MarginaliaOverlay, {
          comments: [open, resolved],
          anchorPositions: [
            { kind: "comment", id: open.id, top: 20 },
            { kind: "comment", id: resolved.id, top: 120 },
          ],
          mode: "rail",
          statusFilter: "open",
          onStatusFilterChange: () => undefined,
        }),
      }),
    );
    expect(html).toContain("Notes (1)");
    expect(html).toContain("Open quote");
    expect(html).not.toContain("Resolved quote");
  });

  it("uses measuredHeights even for collapsed cards so adjacent cards never physically overlap", () => {
    const first = makeComment("cmt_folded", {
      anchor: { quote: "First comment with bound thread" },
      bodyMarkdown: "Collapsed note preview",
      bindingId: asThreadBindingId("thr_bound_1"),
    });
    const second = makeComment("cmt_expanded", {
      anchor: { quote: "Second comment active and expanded" },
      bodyMarkdown: "Expanded note body",
    });

    const layout = computeMarginaliaLayout({
      filteredComments: [first, second],
      anchoredBindings: [],
      anchorPositions: [
        { kind: "comment", id: first.id, top: 100 },
        { kind: "comment", id: second.id, top: 140 },
      ],
      repliesByCommentId: {},
      measuredHeights: {
        [`comment:${first.id}`]: 116,
      },
      hasReplyForm: true,
      deliveryReceipts: {},
      bindings: [makeBinding("thr_bound_1", "running", "Codex Agent")],
      activeCommentId: second.id,
    });

    expect(layout.anchoredCards).toHaveLength(2);
    const firstCard = layout.anchoredCards[0]!;
    const secondCard = layout.anchoredCards[1]!;
    expect(firstCard.item.estimatedHeight).toBe(116);
    expect(secondCard.top).toBeGreaterThanOrEqual(firstCard.top + 116 + 10);

    const foldedWithoutMeasure = estimateMarginaliaCardHeight(first, [], {
      isExpanded: false,
      hasReplyForm: false,
      hasBoundThread: true,
      ignoreBoilerplateNote: true,
    });
    const foldedPlain = estimateMarginaliaCardHeight(
      makeComment("cmt_plain", { bodyMarkdown: "Collapsed note preview" }),
      [],
      {
        isExpanded: false,
        hasReplyForm: false,
        hasBoundThread: false,
        ignoreBoilerplateNote: true,
      },
    );
    expect(foldedWithoutMeasure).toBeGreaterThan(foldedPlain);
  });
});
