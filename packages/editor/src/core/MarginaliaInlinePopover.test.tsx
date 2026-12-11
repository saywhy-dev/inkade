import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asHighlightCommentId,
  asHighlightId,
  asWorkspaceId,
  type DocumentHighlight,
  type HighlightComment,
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
import {
  computeClampedInlinePopoverCoords,
  MarginaliaInlineLayer,
  resolveClickedHighlightMark,
  type MarginaliaInlineAnchorTarget,
} from "./MarginaliaInlinePopover.tsx";
import { measureHighlightInlineBadges } from "./marginalia-surfaces.tsx";

function makeHighlight(
  id: string,
  overrides: Partial<DocumentHighlight> = {},
): DocumentHighlight {
  const now = "2026-12-10T00:00:00.000Z";
  return {
    id: asHighlightId(id),
    workspaceId: asWorkspaceId("ws_default"),
    documentId: asDocumentId("doc_1"),
    anchorKind: "quote",
    quote: "Highlighted phrase",
    prefixContext: "",
    suffixContext: "",
    color: "amber",
    noteMarkdown: "Inline margin note",
    bindingId: null,
    status: "open",
    resolvedAt: null,
    resolvedByType: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeComment(id: string, highlightId: string, bodyMarkdown: string): HighlightComment {
  return {
    id: asHighlightCommentId(id),
    workspaceId: asWorkspaceId("ws_default"),
    highlightId: asHighlightId(highlightId),
    documentId: asDocumentId("doc_1"),
    authorType: "human",
    authorId: "usr_1",
    authorName: "Euan",
    bodyMarkdown,
    sentToAgentAt: null,
    wakeEventId: null,
    createdAt: "2026-12-10T01:00:00.000Z",
  };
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

  it("renders inline badges with comment counts, opens expanded card on mark click, and closes on Escape or outside click", async () => {
    const hl1 = makeHighlight("hl_with_replies", {
      quote: "First quote",
      noteMarkdown: "Check concurrency invariant",
    });
    const hl2 = makeHighlight("hl_no_replies", {
      quote: "Second quote",
      color: "blue",
      noteMarkdown: "",
    });
    const docDiscussion = makeHighlight("hl_doc_only", {
      anchorKind: "document",
      quote: "",
      noteMarkdown: "Whole document discussion",
    });

    const commentsByHighlightId: Record<string, readonly HighlightComment[]> = {
      [hl1.id]: [
        makeComment("cmt_1", hl1.id, "First reply"),
        makeComment("cmt_2", hl1.id, "Second reply"),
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
              const mark = resolveClickedHighlightMark(e.target);
              if (!mark) return;
              const id = mark.getAttribute("data-highlight-id");
              if (!id) return;
              setTarget({
                highlightId: asHighlightId(id),
                anchorRect: mark.getBoundingClientRect(),
                anchorElement: mark,
              });
            }}
            ref={containerRef}
          >
            <p>
              Intro <mark data-color="amber" data-highlight-id={hl1.id}>First quote</mark> mid{" "}
              <mark data-color="blue" data-highlight-id={hl2.id}>Second quote</mark>
            </p>
            <MarginaliaInlineLayer
              activeHighlightId={target?.highlightId ?? null}
              commentsByHighlightId={commentsByHighlightId}
              containerRef={containerRef}
              enabled={enabled}
              highlights={[hl1, hl2, docDiscussion]}
              onAddComment={(id, text) => {
                addedReplies.push({ id, text });
              }}
              onConvertToTask={(hl) => {
                convertedIds.push(hl.id);
              }}
              onResolveHighlight={(id) => {
                resolvedIds.push(id);
              }}
              onSendToAgent={(id) => {
                sentAgentIds.push(id);
              }}
              onTargetChange={setTarget}
              portal={false}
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

    const badge1 = document.querySelector(`[data-testid="marginalia-inline-badge-${hl1.id}"]`);
    const badge1Count = document.querySelector(
      `[data-testid="marginalia-inline-badge-count-${hl1.id}"]`,
    );
    const badge2 = document.querySelector(`[data-testid="marginalia-inline-badge-${hl2.id}"]`);
    const badgeDoc = document.querySelector(
      `[data-testid="marginalia-inline-badge-${docDiscussion.id}"]`,
    );

    expect(badge1).not.toBeNull();
    expect(badge1Count?.textContent).toBe("2");
    expect(badge2).not.toBeNull();
    expect(
      document.querySelector(`[data-testid="marginalia-inline-badge-count-${hl2.id}"]`),
    ).toBeNull();
    expect(badgeDoc).toBeNull();

    // Clicking mark[data-highlight-id] opens the in-place popover with full expanded MarginaliaHighlightCard
    const mark1 = document.querySelector(`mark[data-highlight-id="${hl1.id}"]`) as HTMLElement;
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
      `[data-testid="marginalia-convert-task-${hl1.id}"]`,
    ) as HTMLButtonElement | null;
    expect(convertBtn).not.toBeNull();
    act(() => {
      convertBtn?.click();
    });
    expect(convertedIds).toEqual([hl1.id]);

    const resolveBtn = popover?.querySelector(
      'button[aria-label="Mark resolved"]',
    ) as HTMLButtonElement | null;
    expect(resolveBtn).not.toBeNull();
    act(() => {
      resolveBtn?.click();
    });
    expect(resolvedIds).toEqual([hl1.id]);

    const sendBtn = Array.from(popover?.querySelectorAll("button") ?? []).find((btn) =>
      btn.textContent?.includes("Send to Agent"),
    );
    expect(sendBtn).toBeDefined();
    act(() => {
      sendBtn?.click();
    });
    expect(sentAgentIds).toEqual([hl1.id]);

    // Escape closes the popover
    act(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector('[data-testid="marginalia-inline-popover"]')).toBeNull();

    // Clicking badge opens the popover and outside pointerdown closes it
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
    const hl1 = makeHighlight("hl_edge_1", { quote: "First quote" });
    const hl2 = makeHighlight("hl_edge_2", { quote: "Second quote" });
    const commentsByHighlightId: Record<string, readonly HighlightComment[]> = {
      [hl1.id]: [makeComment("cmt_edge_1", hl1.id, "Reply")],
      [hl2.id]: [makeComment("cmt_edge_2", hl2.id, "Reply 2"), makeComment("cmt_edge_3", hl2.id, "Reply 3")],
    };

    const host = document.createElement("div");
    Object.defineProperty(host, "getBoundingClientRect", {
      value: () => new DOMRect(0, 0, 640, 200),
    });

    const p = document.createElement("p");
    const mark1 = document.createElement("mark");
    mark1.setAttribute("data-highlight-id", hl1.id);
    mark1.textContent = "First quote";
    const mark1Rect = new DOMRect(40, 12, 80, 20);
    Object.defineProperty(mark1, "getClientRects", {
      value: () => Object.assign([mark1Rect], { item: (i: number) => (i === 0 ? mark1Rect : null) }),
    });
    Object.defineProperty(mark1, "getBoundingClientRect", {
      value: () => mark1Rect,
    });

    const mark2 = document.createElement("mark");
    mark2.setAttribute("data-highlight-id", hl2.id);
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

    const layouts = measureHighlightInlineBadges(host, [hl1, hl2], commentsByHighlightId);
    expect(layouts).toHaveLength(2);
    const first = layouts[0]!;
    const second = layouts[1]!;

    // Following word `" and "` sits at [120, 160]; neither badge may overlap it or mark rectangles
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
              Intro <mark data-highlight-id={hl1.id}>First quote</mark> and{" "}
              <mark data-highlight-id={hl2.id}>Second quote</mark>
            </p>
            <MarginaliaInlineLayer
              activeHighlightId={hl1.id}
              commentsByHighlightId={commentsByHighlightId}
              containerRef={{ current: host }}
              enabled
              highlights={[hl1, hl2]}
              onTargetChange={() => undefined}
              portal={false}
              target={null}
            />
          </div>
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const badgesOverlay = mountNode.querySelector('[data-slot="marginalia-inline-badges"]');
    expect(badgesOverlay?.className).not.toContain("overflow-hidden");
    const activeBadge = mountNode.querySelector(`[data-testid="marginalia-inline-badge-${hl1.id}"]`);
    expect(activeBadge?.className).not.toContain("ring-2");
    expect(activeBadge?.className).toContain("border-primary/65");
  });
});
