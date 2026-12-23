import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asBridgeSessionId,
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type EntityCommentRecord,
} from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import type React from "react";
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../test-utils/dom-env.ts";
import { readCommentMarkId } from "./marginalia-helpers.ts";
import {
  computeClampedInlinePopoverCoords,
  MarginaliaInlineLayer,
  resolveClickedCommentMark,
  type MarginaliaInlineAnchorTarget,
} from "./MarginaliaInlinePopover.tsx";
import { measureCommentInlineBadges } from "./marginalia-surfaces.tsx";

function makeComment(
  id: string,
  overrides: Partial<EntityCommentRecord> = {},
): EntityCommentRecord {
  const now = "2026-12-10T00:00:00.000Z";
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
      quote: "Highlighted phrase",
      prefixContext: "",
      suffixContext: "",
    },
    bodyMarkdown: "Inline margin note",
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

function makeReply(id: string, parentId: string, bodyMarkdown: string): EntityCommentRecord {
  return makeComment(id, {
    parentId: asEntityCommentId(parentId),
    anchorKind: "entity",
    anchor: null,
    bodyMarkdown,
    createdAt: "2026-12-10T01:00:00.000Z",
  });
}

describe("MarginaliaInlinePopover & anchor badges", () => {
  let domEnv: EditorDomEnv | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
        await flushEditorTasks();
      });
      root = null;
    }
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("clamps floating popover coordinates inside viewport edges and flips above near bottom", () => {
    const rightClamped = computeClampedInlinePopoverCoords(
      { left: 950, top: 100, bottom: 120 },
      1000,
      768,
      352,
      280,
    );
    expect(rightClamped.x).toBeLessThanOrEqual(1000 - 352 - 12);
    expect(rightClamped.y).toBe(128);

    const bottomFlipped = computeClampedInlinePopoverCoords(
      { left: 40, top: 650, bottom: 670 },
      1000,
      768,
      352,
      280,
    );
    expect(bottomFlipped.y).toBeLessThan(650);
    expect(bottomFlipped.y).toBeGreaterThanOrEqual(12);
  });

  it("renders inline badges with reply counts, opens expanded card on mark click, and closes on Escape or outside click", async () => {
    const cmt1 = makeComment("cmt_with_replies", {
      anchor: { quote: "First quote" },
      bodyMarkdown: "Check concurrency invariant",
    });
    const cmt2 = makeComment("cmt_no_replies", {
      anchor: { quote: "Second quote" },
      color: "sky",
      bodyMarkdown: "",
    });
    const docDiscussion = makeComment("cmt_doc_only", {
      anchorKind: "entity",
      anchor: null,
      bodyMarkdown: "Whole document discussion",
    });

    const repliesByCommentId: Record<string, readonly EntityCommentRecord[]> = {
      [cmt1.id]: [
        makeReply("cmt_r1", cmt1.id, "First reply"),
        makeReply("cmt_r2", cmt1.id, "Second reply"),
      ],
    };

    const resolvedIds: string[] = [];
    const convertedIds: string[] = [];
    const sentAgentIds: string[] = [];
    const addedReplies: Array<{ id: string; text: string }> = [];

    function Harness({ enabled = true }: { readonly enabled?: boolean }): React.ReactElement {
      const containerRef = useRef<HTMLDivElement>(null);
      const [target, setTarget] = useState<MarginaliaInlineAnchorTarget | null>(null);
      return (
        <div>
          <div id="outside-target">Outside prose</div>
          <div
            className="relative"
            onClick={(e) => {
              const mark = resolveClickedCommentMark(e.target);
              const id = readCommentMarkId(mark);
              if (!mark || !id) return;
              setTarget({
                commentId: id,
                anchorRect: mark.getBoundingClientRect(),
                anchorElement: mark,
              });
            }}
            ref={containerRef}
          >
            <p>
              Intro <mark data-color="amber" data-comment-id={cmt1.id}>First quote</mark> mid{" "}
              <mark data-color="sky" data-comment-id={cmt2.id}>Second quote</mark>
            </p>
            <MarginaliaInlineLayer
              activeCommentId={target?.commentId ?? null}
              bindings={[
                {
                  id: asThreadBindingId("bnd_inline_1"),
                  workspaceId: asWorkspaceId("ws_default"),
                  spaceId: asSpaceId("spc_default"),
                  target: { entityType: "document", entityId: asDocumentId("doc_1") },
                  targetTitle: "Doc 1",
                  anchor: { quote: "First quote" },
                  adeKind: "codex",
                  externalWorkspaceId: null,
                  externalThreadId: "thr_inline_1",
                  deepLink: null,
                  title: "Codex Inline",
                  status: "running",
                  lastSummary: null,
                  unreadResult: false,
                  lastSyncedAt: "2026-12-10T00:00:00.000Z",
                  createdAt: "2026-12-10T00:00:00.000Z",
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
                },
              ]}
              bridgeSessions={[
                {
                  id: asBridgeSessionId("brs_inline_1"),
                  workspaceId: asWorkspaceId("ws_default"),
                  harnessName: "codex",
                  adeKind: "codex",
                  externalThreadId: "thr_inline_1",
                  workspacePath: null,
                  pid: null,
                  capabilities: {},
                  status: "online",
                  lastSeenAt: "2026-12-10T00:00:00.000Z",
                  createdAt: "2026-12-10T00:00:00.000Z",
                },
              ]}
              comments={[cmt1, cmt2, docDiscussion]}
              containerRef={containerRef}
              enabled={enabled}
              onAddComment={(id, text) => {
                addedReplies.push({ id, text });
              }}
              onConvertToTask={(cmt) => {
                convertedIds.push(cmt.id);
              }}
              onResolveComment={(id) => {
                resolvedIds.push(id);
              }}
              onSendToAgent={(id) => {
                sentAgentIds.push(id);
              }}
              onTargetChange={setTarget}
              portal={false}
              repliesByCommentId={repliesByCommentId}
              target={target}
            />
          </div>
        </div>
      );
    }

    const mountNode = domEnv?.container;
    if (!mountNode) throw new Error("Missing mount node");
    root = createRoot(mountNode);

    await act(async () => {
      root?.render(
        <InkadeI18nProvider locale="en-US">
          <Harness enabled />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const badge1 = document.querySelector(`[data-testid="marginalia-inline-badge-${cmt1.id}"]`);
    const badge1Count = document.querySelector(
      `[data-testid="marginalia-inline-badge-count-${cmt1.id}"]`,
    );
    const badge2 = document.querySelector(`[data-testid="marginalia-inline-badge-${cmt2.id}"]`);
    const badgeDoc = document.querySelector(
      `[data-testid="marginalia-inline-badge-${docDiscussion.id}"]`,
    );

    expect(badge1).not.toBeNull();
    expect(badge1Count?.textContent).toBe("2");
    expect(badge2).not.toBeNull();
    expect(
      document.querySelector(`[data-testid="marginalia-inline-badge-count-${cmt2.id}"]`),
    ).toBeNull();
    expect(badgeDoc).toBeNull();

    const mark1 = document.querySelector(`mark[data-comment-id="${cmt1.id}"]`) as HTMLElement;
    act(() => {
      mark1.click();
    });

    const popover = document.querySelector('[data-testid="marginalia-inline-popover"]');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain("First quote");
    expect(popover?.textContent).toContain("Check concurrency invariant");
    expect(popover?.textContent).toContain("First reply");
    expect(popover?.textContent).toContain("Second reply");

    const convertBtn = popover?.querySelector(
      `[data-testid="marginalia-convert-task-${cmt1.id}"]`,
    ) as HTMLButtonElement | null;
    expect(convertBtn).not.toBeNull();
    act(() => {
      convertBtn?.click();
    });
    expect(convertedIds).toEqual([cmt1.id]);

    const resolveBtn = popover?.querySelector(
      'button[aria-label="Mark resolved"]',
    ) as HTMLButtonElement | null;
    expect(resolveBtn).not.toBeNull();
    act(() => {
      resolveBtn?.click();
    });
    expect(resolvedIds).toEqual([cmt1.id]);

    const sendBtn = Array.from(popover?.querySelectorAll("button") ?? []).find((btn) =>
      btn.textContent?.includes("Send to Agent"),
    );
    expect(sendBtn).toBeDefined();
    act(() => {
      sendBtn?.click();
    });
    expect(sentAgentIds).toEqual([cmt1.id]);

    act(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector('[data-testid="marginalia-inline-popover"]')).toBeNull();

    act(() => {
      (badge2 as HTMLButtonElement).click();
    });
    const popover2 = document.querySelector('[data-testid="marginalia-inline-popover"]');
    expect(popover2?.textContent).toContain("Second quote");

    const outsideEl = document.getElementById("outside-target");
    act(() => {
      outsideEl?.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
    });
    expect(document.querySelector('[data-testid="marginalia-inline-popover"]')).toBeNull();
  });

  it("anchors inline badges at the safe right margin without overlapping adjacent prose or same-line sibling badges", async () => {
    const cmt1 = makeComment("cmt_edge_1", { anchor: { quote: "First quote" } });
    const cmt2 = makeComment("cmt_edge_2", { anchor: { quote: "Second quote" } });
    const repliesByCommentId: Record<string, readonly EntityCommentRecord[]> = {
      [cmt1.id]: [makeReply("cmt_edge_r1", cmt1.id, "Reply")],
      [cmt2.id]: [
        makeReply("cmt_edge_r2", cmt2.id, "Reply 2"),
        makeReply("cmt_edge_r3", cmt2.id, "Reply 3"),
      ],
    };

    const host = document.createElement("div");
    Object.defineProperty(host, "getBoundingClientRect", {
      value: () => new DOMRect(0, 0, 640, 200),
    });

    const p = document.createElement("p");
    const mark1 = document.createElement("mark");
    mark1.setAttribute("data-comment-id", cmt1.id);
    mark1.textContent = "First quote";
    const mark1Rect = new DOMRect(40, 12, 80, 20);
    Object.defineProperty(mark1, "getClientRects", {
      value: () => Object.assign([mark1Rect], { item: (i: number) => (i === 0 ? mark1Rect : null) }),
    });
    Object.defineProperty(mark1, "getBoundingClientRect", {
      value: () => mark1Rect,
    });

    const mark2 = document.createElement("mark");
    mark2.setAttribute("data-comment-id", cmt2.id);
    mark2.textContent = "Second quote";
    const mark2Rect = new DOMRect(190, 12, 90, 20);
    Object.defineProperty(mark2, "getClientRects", {
      value: () => Object.assign([mark2Rect], { item: (i: number) => (i === 0 ? mark2Rect : null) }),
    });
    Object.defineProperty(mark2, "getBoundingClientRect", {
      value: () => mark2Rect,
    });

    p.append(mark1, document.createTextNode(" and "), mark2);
    host.appendChild(p);
    domEnv!.container.appendChild(host);

    const layouts = measureCommentInlineBadges(host, [cmt1, cmt2], repliesByCommentId);
    expect(layouts).toHaveLength(2);
    const first = layouts[0]!;
    const second = layouts[1]!;

    expect(first.left).toBeGreaterThanOrEqual(600);
    expect(second.left).toBeGreaterThanOrEqual(550);
    expect(second.left + 34).toBeLessThanOrEqual(first.left);

    const mountNode = domEnv!.container;
    root = createRoot(mountNode);
    await act(async () => {
      root?.render(
        <InkadeI18nProvider locale="en-US">
          <div className="relative" ref={(el) => {
            if (el) {
              Object.defineProperty(el, "getBoundingClientRect", {
                configurable: true,
                value: () => new DOMRect(0, 0, 640, 200),
              });
            }
          }}>
            <p>
              Intro <mark data-comment-id={cmt1.id}>First quote</mark> and{" "}
              <mark data-comment-id={cmt2.id}>Second quote</mark>
            </p>
            <MarginaliaInlineLayer
              activeCommentId={cmt1.id}
              comments={[cmt1, cmt2]}
              containerRef={{ current: host }}
              enabled
              onTargetChange={() => undefined}
              portal={false}
              repliesByCommentId={repliesByCommentId}
              target={null}
            />
          </div>
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const badgesOverlay = mountNode.querySelector('[data-slot="marginalia-inline-badges"]');
    expect(badgesOverlay?.className).not.toContain("overflow-hidden");
    expect(badgesOverlay?.getAttribute("data-inkade-ui-overlay")).toBeNull();
    const activeBadge = mountNode.querySelector(`[data-testid="marginalia-inline-badge-${cmt1.id}"]`);
    expect(activeBadge?.className).not.toContain("ring-2");
    expect(activeBadge?.className).toContain("border-primary/65");
    expect(activeBadge?.getAttribute("data-inkade-ui-overlay")).toBeNull();
    expect(mountNode.querySelector('[data-inkade-ui-overlay="true"]')).toBeNull();
  });

  it("applies the shared status filter to inline badges and the open popover", () => {
    const openComment = makeComment("cmt_filter_inline_open", { anchor: { quote: "Open quote" } });
    const resolvedComment = makeComment("cmt_filter_inline_resolved", {
      anchor: { quote: "Resolved quote" },
      status: "resolved",
      resolvedAt: "2026-12-10T01:00:00.000Z",
    });
    const mountNode = domEnv?.container;
    if (!mountNode) throw new Error("Missing mount node");
    root = createRoot(mountNode);
    const renderLayer = (statusFilter: "all" | "open") =>
      act(() => {
        root!.render(
          <InkadeI18nProvider locale="en-US">
            <div className="relative">
              <p>
                <mark data-comment-id={openComment.id}>Open quote</mark>
                <mark data-comment-id={resolvedComment.id}>Resolved quote</mark>
              </p>
              <MarginaliaInlineLayer
                activeCommentId={null}
                comments={[openComment, resolvedComment]}
                containerRef={{ current: mountNode }}
                enabled
                onTargetChange={() => undefined}
                portal={false}
                statusFilter={statusFilter}
                target={null}
              />
            </div>
          </InkadeI18nProvider>,
        );
      });

    renderLayer("open");
    expect(
      document.querySelector(`[data-testid="marginalia-inline-badge-${openComment.id}"]`),
    ).not.toBeNull();
    expect(
      document.querySelector(`[data-testid="marginalia-inline-badge-${resolvedComment.id}"]`),
    ).toBeNull();

    renderLayer("all");
    expect(
      document.querySelector(`[data-testid="marginalia-inline-badge-${resolvedComment.id}"]`),
    ).not.toBeNull();
  });
});
