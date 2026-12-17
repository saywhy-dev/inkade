"use client";

import type {
  AdeThreadBinding,
  CommentColor,
  HighlightColor,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, EditorPopoverSurface, GlideHighlight, Input, Separator } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import { EraserIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ARTICLE_BLOCK_TYPES } from "../../core/editor-actions.ts";
import { COMMENT_COLOR_SPECS } from "../../core/marginalia-colors.ts";
import {
  AgentMentionInlineMenu,
  AgentMentionPickerTriggerButton,
  AgentMentionSelectedPill,
} from "../../core/MarginaliaReplyParts.tsx";
import { useAgentMentionComposer } from "../../core/useAgentMentionComposer.ts";
import { normalizeExternalUrl } from "../../core/url-utils.ts";
import {
  BUBBLE_MENU_PLUGIN_KEYS,
  dispatchBubbleMenuMeta,
  extractSelectionAnchorWithContext,
  shouldShowSelectionBubble,
  useEditorDomAnchor,
} from "./floating-menu-helpers.ts";

export type BubbleDrawerState =
  | { readonly kind: "closed" }
  | { readonly kind: "turn" }
  | { readonly kind: "highlight" }
  | { readonly kind: "link"; readonly draft: string; readonly error: string | null }
  | {
      readonly kind: "note";
      readonly quote: string;
      readonly prefixContext: string;
      readonly suffixContext: string;
      readonly color: CommentColor;
      readonly draft: string;
    };

export const CLOSED_BUBBLE_DRAWER: BubbleDrawerState = { kind: "closed" };

export interface SelectionBubbleFlipOptions {
  readonly fallbackPlacements: ("bottom" | "top-start" | "bottom-start")[];
  readonly boundary?: Element[];
  readonly crossAxis?: boolean;
  readonly padding: number;
}

/**
 * Keeps the floating bubble menu inside `.ProseMirror`'s top edge (below `InlineDocumentMetaStrip`)
 * and the active scroll viewport, flipping below the first paragraph when space above is tight.
 */
export function resolveSelectionBubbleFlipOptions(
  editorDom: Element | null,
  scrollTarget: HTMLElement | Window | undefined,
): SelectionBubbleFlipOptions {
  const boundary: Element[] = [];
  if (editorDom) boundary.push(editorDom);
  if (typeof Element !== "undefined" && scrollTarget instanceof Element) {
    boundary.push(scrollTarget);
  }
  return {
    fallbackPlacements: ["bottom", "top-start", "bottom-start"],
    ...(boundary.length > 0
      ? { boundary, crossAxis: false, padding: 8 }
      : { padding: 12 }),
  };
}

export function useSelectionBubbleController(
  editor: Editor,
  disabled: boolean,
  scrollTarget: HTMLElement | Window | undefined,
) {
  const [drawer, setDrawer] = useState<BubbleDrawerState>(CLOSED_BUBBLE_DRAWER);
  const editorDom = useEditorDomAnchor(editor);
  const drawerKind = drawer.kind;
  const prevDisabledRef = useRef(disabled);

  useEffect(() => {
    if (typeof requestAnimationFrame === "undefined") return;
    const raf = requestAnimationFrame(() => {
      dispatchBubbleMenuMeta(editor, BUBBLE_MENU_PLUGIN_KEYS.selection, "updatePosition");
    });
    return () => cancelAnimationFrame(raf);
  }, [drawerKind, editor]);

  useEffect(() => {
    const prevDisabled = prevDisabledRef.current;
    prevDisabledRef.current = disabled;
    if (prevDisabled === disabled || editor.isDestroyed) return;
    if (disabled) {
      dispatchBubbleMenuMeta(editor, BUBBLE_MENU_PLUGIN_KEYS.selection, "hide");
      return;
    }
    if (!shouldShowSelectionBubble(editor, false) || typeof requestAnimationFrame === "undefined") {
      return;
    }
    const raf = requestAnimationFrame(() => {
      if (!shouldShowSelectionBubble(editor, false)) return;
      dispatchBubbleMenuMeta(editor, BUBBLE_MENU_PLUGIN_KEYS.selection, "show");
      dispatchBubbleMenuMeta(editor, BUBBLE_MENU_PLUGIN_KEYS.selection, "updatePosition");
    });
    return () => cancelAnimationFrame(raf);
  }, [disabled, editor]);

  const handleBubbleHide = useCallback(() => setDrawer(CLOSED_BUBBLE_DRAWER), []);

  const bubbleOptions = useMemo(
    () => ({
      strategy: "fixed" as const,
      placement: "top" as const,
      offset: typeof window !== "undefined" && window.innerWidth < 640 ? 12 : 10,
      flip: resolveSelectionBubbleFlipOptions(editorDom, scrollTarget),
      shift: { padding: 14 },
      hide: true,
      ...(scrollTarget ? { scrollTarget } : {}),
      onHide: handleBubbleHide,
    }),
    [editorDom, handleBubbleHide, scrollTarget],
  );

  const shouldShowBubble = useCallback(
    ({ editor: ed }: { readonly editor: Editor }) => shouldShowSelectionBubble(ed, disabled),
    [disabled],
  );

  return { drawer, setDrawer, drawerKind, bubbleOptions, shouldShowBubble };
}
export interface BubbleMenuDrawerProps {
  readonly editor: Editor;
  readonly drawer: BubbleDrawerState;
  readonly hasActiveLink: boolean;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly setDrawer: React.Dispatch<React.SetStateAction<BubbleDrawerState>>;
  readonly onHighlightSelection?:
    | ((input: { readonly quote: string; readonly color: HighlightColor }) => void)
    | undefined;
  readonly onCreateComment?:
    | ((input: {
        readonly quote: string;
        readonly prefixContext: string;
        readonly suffixContext: string;
        readonly color: CommentColor;
        readonly bodyMarkdown?: string | undefined;
        readonly mentionBindingId?: ThreadBindingId | undefined;
      }) => void)
    | undefined;
}

const BUBBLE_TURN_SPECS = ARTICLE_BLOCK_TYPES.filter((spec) => spec.includeInBubbleTurn);
const EMPTY_DRAWER_BINDINGS: readonly AdeThreadBinding[] = [];

function BubbleNotePanel({
  bindings,
  drawer,
  setDrawer,
  onCreateComment,
}: {
  readonly bindings: readonly AdeThreadBinding[];
  readonly drawer: Extract<BubbleDrawerState, { readonly kind: "note" }>;
  readonly setDrawer: React.Dispatch<React.SetStateAction<BubbleDrawerState>>;
  readonly onCreateComment: NonNullable<BubbleMenuDrawerProps["onCreateComment"]>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    mentionCandidates,
    filteredMentionCandidates,
    selectedMentionCandidate,
    structuredPayload,
    mentionPickerOpen,
    setMentionPickerOpen,
    showMentionMenu,
    handleSelectMentionCandidate,
    clearMentionSelection,
  } = useAgentMentionComposer({
    draft: drawer.draft,
    onDraftChange: (nextDraft) =>
      setDrawer((prev) => (prev.kind === "note" ? { ...prev, draft: nextDraft } : prev)),
    bindings,
  });

  return (
    <EditorPopoverSurface
      as="form"
      className="w-80"
      data-slot="editor-bubble-note-panel"
      density="panel"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onCreateComment({
          quote: drawer.quote,
          prefixContext: drawer.prefixContext,
          suffixContext: drawer.suffixContext,
          color: drawer.color,
          bodyMarkdown: structuredPayload.bodyMarkdown.trim(),
          ...(structuredPayload.mentionBindingId
            ? { mentionBindingId: structuredPayload.mentionBindingId }
            : {}),
        });
        clearMentionSelection();
        setDrawer(CLOSED_BUBBLE_DRAWER);
      }}
    >
      <div className="flex items-center gap-1.5">
        {COMMENT_COLOR_SPECS.map((spec) => (
          <button
            aria-label={t(spec.i18nKey)}
            className={cn(
              "size-4 cursor-pointer rounded-full border border-black/10 transition-transform hover:scale-110 dark:border-white/15",
              spec.swatchClass,
              drawer.color === spec.color &&
                "outline-2 outline-offset-1 outline-foreground/75",
            )}
            key={spec.color}
            onClick={() => setDrawer({ ...drawer, color: spec.color })}
            type="button"
          />
        ))}
      </div>
      <Input
        autoFocus
        onChange={(e) => setDrawer({ ...drawer, draft: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            clearMentionSelection();
            setDrawer(CLOSED_BUBBLE_DRAWER);
          }
        }}
        placeholder={t("reader.notePlaceholder")}
        size="sm"
        value={drawer.draft}
      />
      {showMentionMenu && (
        <AgentMentionInlineMenu
          candidates={filteredMentionCandidates}
          onSelectCandidate={handleSelectMentionCandidate}
        />
      )}
      {selectedMentionCandidate && (
        <AgentMentionSelectedPill
          candidate={selectedMentionCandidate}
          onClear={clearMentionSelection}
        />
      )}
      <div className="flex items-center justify-between gap-1.5">
        <div>
          {mentionCandidates.length > 0 && (
            <AgentMentionPickerTriggerButton
              onToggle={() => setMentionPickerOpen((prev) => !prev)}
              open={mentionPickerOpen}
            />
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            onClick={() => {
              clearMentionSelection();
              setDrawer(CLOSED_BUBBLE_DRAWER);
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("common.cancel")}
          </Button>
          <Button size="sm" type="submit">
            {t("reader.saveNote")}
          </Button>
        </div>
      </div>
    </EditorPopoverSurface>
  );
}

export function BubbleMenuDrawer({
  editor,
  drawer,
  hasActiveLink,
  bindings = EMPTY_DRAWER_BINDINGS,
  setDrawer,
  onHighlightSelection,
  onCreateComment,
}: BubbleMenuDrawerProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();

  switch (drawer.kind) {
    case "closed":
      return null;

    case "turn":
      return (
        <EditorPopoverSurface className="w-44" data-slot="editor-bubble-turn-panel" density="menu">
          <GlideHighlight
            className="flex flex-col gap-0.5"
            highlightClassName="rounded-[var(--radius-menu-item)] bg-accent"
            mode="pointer"
          >
            {BUBBLE_TURN_SPECS.map((spec) => {
              const Icon = spec.icon;
              const active = spec.isActive(editor);
              const labelKey = spec.bubbleLabelKey ?? spec.menuLabelKey;
              return (
                <button
                  className={cn(
                    "relative z-10 flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent/60 in-data-[glide-visible=true]:hover:bg-transparent",
                    active
                      ? "bg-accent/70 text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  data-glide-item
                  key={spec.target}
                  onClick={() => {
                    spec.toggleFromToolbar(editor);
                    setDrawer(CLOSED_BUBBLE_DRAWER);
                  }}
                  type="button"
                >
                  <Icon className="size-3.5" />
                  <span>{t(labelKey)}</span>
                </button>
              );
            })}
          </GlideHighlight>
        </EditorPopoverSurface>
      );

    case "highlight":
      return (
        <EditorPopoverSurface
          className="w-fit gap-1.5 px-2 py-1"
          data-slot="editor-bubble-highlight-panel"
          density="toolbar"
        >
          {COMMENT_COLOR_SPECS.map((spec) => (
            <button
              aria-label={t(spec.i18nKey)}
              className={cn(
                "size-4 cursor-pointer rounded-full border border-black/10 transition-transform hover:scale-110 dark:border-white/15",
                spec.swatchClass,
              )}
              key={spec.color}
              onClick={() => {
                const anchor = extractSelectionAnchorWithContext(editor, " ");
                if (onCreateComment && anchor) {
                  onCreateComment({
                    quote: anchor.quote,
                    prefixContext: anchor.prefixContext,
                    suffixContext: anchor.suffixContext,
                    color: spec.color,
                  });
                } else if (onHighlightSelection && anchor) {
                  onHighlightSelection({ quote: anchor.quote, color: spec.markColor });
                } else {
                  editor.chain().focus().setMark("inkadeHighlight", { color: spec.markColor }).run();
                }
                setDrawer(CLOSED_BUBBLE_DRAWER);
              }}
              type="button"
            />
          ))}
          <Separator className="mx-0.5 h-3.5" orientation="vertical" />
          <Button
            aria-label={t("editor.bubbleHighlightClear")}
            onClick={() => {
              editor.chain().focus().unsetMark("inkadeHighlight").run();
              setDrawer(CLOSED_BUBBLE_DRAWER);
            }}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <EraserIcon className="size-3.5" />
          </Button>
        </EditorPopoverSurface>
      );

    case "link":
      return (
        <EditorPopoverSurface
          as="form"
          className="gap-1.5 p-2"
          data-slot="editor-bubble-link-panel"
          density="panel"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = drawer.draft.trim();
            if (trimmed) {
              const clean = normalizeExternalUrl(trimmed);
              if (!clean) {
                setDrawer({ ...drawer, error: t("validation.urlInvalid") });
                return;
              }
              editor.chain().focus().extendMarkRange("link").setLink({ href: clean }).run();
            } else {
              editor.chain().focus().extendMarkRange("link").unsetLink().run();
            }
            setDrawer(CLOSED_BUBBLE_DRAWER);
          }}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <Input
              autoFocus
              className="w-52 max-w-[55vw] text-xs"
              onChange={(e) => setDrawer({ ...drawer, draft: e.target.value, error: null })}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setDrawer(CLOSED_BUBBLE_DRAWER);
                }
              }}
              placeholder={t("editor.bubbleLinkPlaceholder")}
              size="sm"
              value={drawer.draft}
            />
            <Button size="sm" type="submit">
              {t("editor.bubbleApplyLink")}
            </Button>
            {hasActiveLink && (
              <Button
                onClick={() => {
                  editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  setDrawer(CLOSED_BUBBLE_DRAWER);
                }}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("editor.bubbleRemoveLink")}
              </Button>
            )}
          </div>
          {drawer.error && <p className="px-1 text-xs text-destructive-text">{drawer.error}</p>}
        </EditorPopoverSurface>
      );

    case "note":
      if (!onCreateComment) return null;
      return (
        <BubbleNotePanel
          bindings={bindings}
          drawer={drawer}
          onCreateComment={onCreateComment}
          setDrawer={setDrawer}
        />
      );
  }
}
