"use client";

import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  CommentColor,
  HighlightColor,
  SelectionAnchor,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import { type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import type React from "react";
import { useState } from "react";
import { getCommentColorSpec } from "../../core/marginalia-colors.ts";
import { SelectionActionBar } from "../../core/SelectionActionBar.tsx";
import type { PromoteChecklistToTaskHandler } from "../../core/task-embed-types.ts";
import {
  BubbleMenuDrawer,
  CLOSED_BUBBLE_DRAWER,
  useSelectionBubbleController,
} from "./BubbleMenuDrawers.tsx";
import { BubbleHighlightPanel } from "../../core/BubbleHighlightPanel.tsx";
import { BubbleMenuControls } from "./editor-bubble-menu-controls.tsx";
import {
  BUBBLE_MENU_PLUGIN_KEYS,
  extractSelectionAnchorWithContext,
  shouldAllowFloatingMenuFocus,
  useEditorBubblePortalScope,
  useEditorScrollTarget,
  useInstantBubbleScrollSync,
} from "./floating-menu-helpers.ts";
import { useBubbleMenuEditorState } from "./use-bubble-menu-editor-state.ts";

export interface EditorBubbleMenuProps {
  readonly editor: Editor;
  readonly disabled?: boolean | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly onlineBridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly onHighlightSelection?: ((input: { readonly quote: string; readonly color: HighlightColor }) => void) | undefined;
  readonly onCreateComment?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: CommentColor;
    readonly bodyMarkdown?: string | undefined;
    readonly mentionBindingId?: ThreadBindingId | undefined;
  }) => void) | undefined;
  readonly onAskAgent?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly onPromoteChecklistToTask?: PromoteChecklistToTaskHandler | undefined;
  readonly onExtractBlockToDocument?: ((payload: {
    readonly markdown: string;
    readonly titleHint: string;
    readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
  }) => void) | undefined;
  readonly onOpenAiMenu: () => void;
  readonly onOpenLookup?: (() => void) | undefined;
  readonly showAiShortcuts?: boolean | undefined;
}

/**
 * Streamlined 9-slot floating selection toolbar (Linear-density):
 * `[Block ▾] | [B] [I] [S] [</>] | [Link] [Highlight/Note] | [AI ▾] [⋯]`
 */
export function EditorBubbleMenu({
  editor,
  disabled = false,
  bindings,
  onlineBridgeSessions = [],
  onHighlightSelection,
  onCreateComment,
  onAskAgent,
  onPromoteChecklistToTask,
  onExtractBlockToDocument,
  onOpenAiMenu,
  onOpenLookup,
  showAiShortcuts = true,
}: EditorBubbleMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const scrollTarget = useEditorScrollTarget(editor);
  const { scopeAttrs, appendToBody } = useEditorBubblePortalScope(editor);
  const { className: sepiaClassName, ...portalDataAttrs } = scopeAttrs;
  useInstantBubbleScrollSync(editor, BUBBLE_MENU_PLUGIN_KEYS.selection, scrollTarget, !disabled);
  const { drawer, setDrawer, drawerKind, bubbleOptions, shouldShowBubble } =
    useSelectionBubbleController(editor, disabled, scrollTarget);

  const editorState = useBubbleMenuEditorState(editor);
  const currentBlockLabel = t(editorState.blockLabelKey);
  const [commentColor, setCommentColor] = useState<CommentColor>("amber");

  const applyHighlightOrComment = (
    color: CommentColor,
    bodyDraft: string,
    mentionBindingId?: ThreadBindingId,
  ): void => {
    const anchor = extractSelectionAnchorWithContext(editor, " ");
    if (!anchor) {
      setDrawer(CLOSED_BUBBLE_DRAWER);
      return;
    }
    const bodyMarkdown = bodyDraft.trim();
    const markColor = getCommentColorSpec(color).markColor;
    if (onCreateComment) {
      onCreateComment({
        quote: anchor.quote,
        prefixContext: anchor.prefixContext,
        suffixContext: anchor.suffixContext,
        color,
        bodyMarkdown: bodyMarkdown.length > 0 ? bodyMarkdown : undefined,
        ...(mentionBindingId ? { mentionBindingId } : {}),
      });
    } else if (onHighlightSelection) {
      onHighlightSelection({ quote: anchor.quote, color: markColor });
    } else {
      editor.chain().focus().setMark("inkadeHighlight", { color: markColor }).run();
    }
    setDrawer(CLOSED_BUBBLE_DRAWER);
  };

  const handleClearHighlight = (): void => {
    editor.chain().focus().unsetMark("inkadeHighlight").run();
    setDrawer(CLOSED_BUBBLE_DRAWER);
  };

  return (
    <BubbleMenu
      {...portalDataAttrs}
      appendTo={appendToBody}
      className={cn("top-0 left-0 z-[var(--z-popup)]", sepiaClassName)}
      editor={editor}
      options={bubbleOptions}
      pluginKey={BUBBLE_MENU_PLUGIN_KEYS.selection}
      resizeDelay={0}
      shouldShow={shouldShowBubble}
      updateDelay={24}
    >
      <div
        className={cn("not-typeset relative z-[var(--z-popup)]", disabled && "hidden")}
        data-testid="editor-bubble-menu"
        onMouseDown={(e) => {
          if (!shouldAllowFloatingMenuFocus(e.target)) e.preventDefault();
        }}
      >
        <SelectionActionBar
          drawer={
            drawerKind === "highlight" ? (
              <BubbleHighlightPanel
                bindings={bindings}
                color={commentColor}
                onApply={applyHighlightOrComment}
                onClear={handleClearHighlight}
                onClose={() => setDrawer(CLOSED_BUBBLE_DRAWER)}
                onColorChange={setCommentColor}
                onCreateComment={onCreateComment}
                onlineBridgeSessions={onlineBridgeSessions}
              />
            ) : (
              <BubbleMenuDrawer
                drawer={drawer}
                editor={editor}
                hasActiveLink={editorState.link}
                onCreateComment={onCreateComment}
                onHighlightSelection={onHighlightSelection}
                setDrawer={setDrawer}
              />
            )
          }
          drawerOpen={drawerKind !== "closed"}
          morphKey={`${currentBlockLabel}-${drawerKind}`}
          pillClassName="bg-popover/98 backdrop-blur-md"
        >
          <BubbleMenuControls
            currentBlockLabel={currentBlockLabel}
            drawerKind={drawerKind}
            editor={editor}
            editorState={editorState}
            onAskAgent={onAskAgent}
            onExtractBlockToDocument={onExtractBlockToDocument}
            onOpenAiMenu={onOpenAiMenu}
            onOpenLookup={onOpenLookup}
            onPromoteChecklistToTask={onPromoteChecklistToTask}
            setDrawer={setDrawer}
            showAiShortcuts={showAiShortcuts}
          />
        </SelectionActionBar>
      </div>
    </BubbleMenu>
  );
}
