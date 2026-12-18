import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { asDocumentId, asEntityCommentId, type EntityCommentRecord } from "@inkade/core";
import { initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../test-utils/dom-env.ts";
import {
  MarginaliaHighlightCard,
  type MarginaliaCommentCardActions,
  type MarginaliaCommentCardState,
} from "./MarginaliaHighlightCard.tsx";
import { MarginaliaInlinePopover } from "./MarginaliaInlinePopover.tsx";
import { MarginaliaOverlay } from "./MarginaliaOverlay.tsx";

const COMMENT: EntityCommentRecord = {
  id: asEntityCommentId("cmt_craft_1"),
  workspaceId: "ws_1" as EntityCommentRecord["workspaceId"],
  spaceId: "spc_1" as EntityCommentRecord["spaceId"],
  targetType: "document",
  targetId: asDocumentId("doc_craft_1"),
  parentId: null,
  anchorKind: "text_quote",
  color: "amber",
  anchor: { quote: "Quoted sentence", prefixContext: "", suffixContext: "" },
  bodyMarkdown: "",
  status: "open",
  trustTier: "owner_authored",
  authorType: "human",
  authorId: null,
  authorName: "",
  bindingId: null,
  wakeEventId: null,
  sentToAgentAt: null,
  resolvedAt: null,
  resolvedByType: null,
  version: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  deletedAt: null,
};

const STATE: MarginaliaCommentCardState = {
  isActive: false,
  isHovered: false,
  isDrifted: false,
  isEditing: false,
  isExpanded: false,
  isSending: false,
  isReplying: false,
  bodyDraft: "",
  replyDraft: "",
  sessionPickerOpen: false,
  readOnly: false,
  canAddComment: true,
  canSendToAgent: false,
};

const ACTIONS: MarginaliaCommentCardActions = {
  onSelectComment: () => undefined,
  onToggleExpand: () => undefined,
  onToggleEdit: () => undefined,
  onBodyDraftChange: () => undefined,
  onCancelEdit: () => undefined,
  onSaveEdit: () => undefined,
  onUpdateComment: () => undefined,
  onDeleteComment: () => undefined,
  onResolveComment: () => undefined,
  onAskFromComment: () => undefined,
  onConvertToTask: () => undefined,
  onReplyDraftChange: () => undefined,
  onSubmitReply: () => Promise.resolve(),
  onSessionPickerOpenChange: () => undefined,
  onDispatchToAgent: () => Promise.resolve(),
};

describe("MarginaliaHighlightCard action hit targets", () => {
  beforeAll(() => {
    initInkadeI18n("en-US");
  });

  afterAll(() => {
    initInkadeI18n("zh-CN");
  });

  it("renders floating header actions inside marginalia-card-actions slot with accessible labels and icons", () => {
    const html = renderToStaticMarkup(
      <MarginaliaHighlightCard
        actions={ACTIONS}
        item={{ comment: COMMENT, replies: [], bindings: [], onlineBridgeSessions: [] }}
        state={STATE}
      />,
    );
    const actionsMatch = /<div[^>]*data-slot="marginalia-card-actions"[^>]*>([\s\S]*?)<\/div>/.exec(
      html,
    );
    expect(actionsMatch).not.toBeNull();
    const actionsHtml = actionsMatch?.[1] ?? "";
    const actionLabels = [
      "Mark resolved",
      "Edit note",
      "Ask Agent",
      "Convert to task",
      "Delete highlight",
    ];
    const renderedButtons = actionsHtml.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
    expect(renderedButtons).toHaveLength(actionLabels.length);
    for (const label of actionLabels) {
      const buttonHtml = renderedButtons.find((btn) => btn.includes(`aria-label="${label}"`));
      expect(buttonHtml, `button ${label}`).toBeDefined();
      expect(buttonHtml).toContain("<svg");
    }
    expect(html).not.toContain("md:hidden");
    expect(html).toContain('data-inkade-surface="standalone"');
    expect(html).not.toContain(`data-testid="marginalia-footer-convert-task-${COMMENT.id}"`);
    expect(html.match(new RegExp(`data-testid="marginalia-convert-task-${COMMENT.id}"`, "g"))).toHaveLength(1);
  });

  it("strips outer border and shadow when surface=embedded", () => {
    const html = renderToStaticMarkup(
      <MarginaliaHighlightCard
        actions={ACTIONS}
        item={{ comment: COMMENT, replies: [], bindings: [], onlineBridgeSessions: [] }}
        state={{ ...STATE, isActive: true }}
        surface="embedded"
      />,
    );
    expect(html).toContain('data-inkade-surface="embedded"');
    expect(html).toContain("border-0");
    expect(html).toContain("shadow-none");
    expect(html).not.toContain("border-border/80");
    expect(html).not.toContain("border-primary/65");
  });
});

describe("MarginaliaHighlightCard active collapse & embedded surfaces", () => {
  let domEnv: EditorDomEnv | null = null;
  let root: Root | null = null;

  afterEach(async () => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("allows collapsing an active open comment card and re-expanding it (#3 deadlock fix)", async () => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    const commentWithBody: EntityCommentRecord = {
      ...COMMENT,
      bodyMarkdown: "Detailed review note",
    };

    root = createRoot(domEnv.container);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <MarginaliaOverlay
            activeCommentId={commentWithBody.id}
            anchorPositions={[{ kind: "comment", id: commentWithBody.id, top: 20 }]}
            comments={[commentWithBody]}
            mode="rail"
            onAddComment={() => undefined}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const toggleBtn = () =>
      domEnv!.container.querySelector<HTMLButtonElement>(
        `[data-marginalia-comment-id="${commentWithBody.id}"] button[aria-expanded]`,
      );
    expect(toggleBtn()?.getAttribute("aria-expanded")).toBe("true");
    expect(
      domEnv.container.querySelector(`[data-marginalia-comment-id="${commentWithBody.id}"] [data-testid="highlight-comment-list"]`),
    ).toBeNull();
    expect(
      domEnv.container.querySelector(
        `[data-marginalia-comment-id="${commentWithBody.id}"] [aria-label="Hide notes"]`,
      ),
    ).toBeNull();

    act(() => {
      toggleBtn()?.click();
    });
    expect(toggleBtn()?.getAttribute("aria-expanded")).toBe("false");

    act(() => {
      toggleBtn()?.click();
    });
    expect(toggleBtn()?.getAttribute("aria-expanded")).toBe("true");
  });

  it("renders orphan disclosure and MarginaliaInlinePopover with surface=embedded and scoped EditorPortal", async () => {
    domEnv = installEditorDomEnv({
      html: `<!doctype html><html><body>
        <div data-skin="sketch" data-fixed-light="true" data-icon-pack="lucide" data-paper="sepia" id="host">
          <div id="mount"></div>
        </div>
      </body></html>`,
      locale: "en-US",
    });

    const orphanComment: EntityCommentRecord = {
      ...COMMENT,
      id: asEntityCommentId("cmt_orphan_embed"),
      bodyMarkdown: "Orphaned comment body",
    };

    function PopoverHost(): React.ReactElement {
      const containerRef = useRef<HTMLDivElement>(null);
      return (
        <div ref={containerRef}>
          <MarginaliaOverlay
            anchorPositions={[]}
            comments={[orphanComment]}
            mode="rail"
          />
          <MarginaliaInlinePopover
            anchorRect={new DOMRect(40, 40, 80, 20)}
            comment={orphanComment}
            containerRef={containerRef}
            onClose={() => undefined}
            open
            portal
          />
        </div>
      );
    }

    const mount = domEnv.document.getElementById("mount")!;
    root = createRoot(mount);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <PopoverHost />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const orphanTrigger = mount.querySelector<HTMLButtonElement>(
      '[data-testid="marginalia-orphans-disclosure"] > button',
    );
    expect(orphanTrigger).not.toBeNull();
    act(() => {
      orphanTrigger?.click();
    });
    const orphanCard = mount.querySelector(
      `[data-testid="marginalia-orphans-disclosure"] [data-marginalia-comment-id="${orphanComment.id}"]`,
    );
    expect(orphanCard?.getAttribute("data-inkade-surface")).toBe("embedded");

    const popover = domEnv.document.querySelector('[data-testid="marginalia-inline-popover"]');
    expect(popover).not.toBeNull();
    const portalWrapper = popover?.closest('[data-inkade-portal="true"]');
    expect(portalWrapper?.getAttribute("data-skin")).toBe("sketch");
    expect(portalWrapper?.getAttribute("data-fixed-light")).toBe("true");
    expect(portalWrapper?.getAttribute("data-icon-pack")).toBe("lucide");
    expect(portalWrapper?.getAttribute("data-inkade-ui-overlay")).toBe("true");
    expect(portalWrapper?.className).toContain("inkade-paper-sepia");

    const popoverCard = popover?.querySelector(`[data-marginalia-comment-id="${orphanComment.id}"]`);
    expect(popoverCard?.getAttribute("data-inkade-surface")).toBe("embedded");
  });

  it("keeps floating header actions hidden while expanded/active until hovered or focused (P1-3)", async () => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    const resolvedComment: EntityCommentRecord = {
      ...COMMENT,
      status: "resolved",
      bodyMarkdown: "Detailed body",
    };

    root = createRoot(domEnv.container);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <MarginaliaHighlightCard
            actions={ACTIONS}
            item={{ comment: resolvedComment, replies: [], bindings: [], onlineBridgeSessions: [] }}
            state={{ ...STATE, isExpanded: true, isActive: true, isDrifted: true, isHovered: false }}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const getActionsBar = () =>
      domEnv!.container.querySelector<HTMLElement>('[data-slot="marginalia-card-actions"]');
    const actionsBar = getActionsBar();
    expect(actionsBar).not.toBeNull();
    expect(actionsBar!.classList.contains("opacity-0")).toBe(true);
    expect(actionsBar!.classList.contains("pointer-events-none")).toBe(true);
    expect(actionsBar!.classList.contains("opacity-100")).toBe(false);
    expect(actionsBar!.className).toContain("group-hover/mcard:opacity-100");
    expect(actionsBar!.className).toContain("group-focus-within/mcard:opacity-100");
    expect(actionsBar!.className).toContain("pointer-coarse:opacity-100");
    expect(domEnv.container.textContent).toContain("Anchor drifted");
    expect(domEnv.container.textContent).toContain("Resolved");

    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <MarginaliaHighlightCard
            actions={ACTIONS}
            item={{ comment: resolvedComment, replies: [], bindings: [], onlineBridgeSessions: [] }}
            state={{ ...STATE, isExpanded: true, isActive: true, isDrifted: true, isHovered: true }}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const hoveredBar = getActionsBar();
    expect(hoveredBar!.classList.contains("opacity-100")).toBe(true);
    expect(hoveredBar!.classList.contains("pointer-events-auto")).toBe(true);
    expect(hoveredBar!.classList.contains("opacity-0")).toBe(false);
  });
});
