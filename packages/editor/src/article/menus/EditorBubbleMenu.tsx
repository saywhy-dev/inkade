"use client";

import type { HighlightColor, SelectionAnchor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import { type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import type React from "react";
import { useState } from "react";
import { SelectionActionBar } from "../../core/SelectionActionBar.tsx";
import {
  BubbleMenuDrawer,
  CLOSED_BUBBLE_DRAWER,
  useSelectionBubbleController,
} from "./BubbleMenuDrawers.tsx";
import { BubbleHighlightPanel } from "./editor-bubble-highlight-panel.tsx";
import { BubbleMenuControls } from "./editor-bubble-menu-controls.tsx";
import {
  BUBBLE_MENU_PLUGIN_KEYS,
  extractSelectionAnchorWithContext,
  useBubbleMenuPortalTarget,
  useEditorScrollTarget,
  useInstantBubbleScrollSync,
} from "./floating-menu-helpers.ts";
import { useBubbleMenuEditorState } from "./use-bubble-menu-editor-state.ts";

export interface EditorBubbleMenuProps {
  readonly editor: Editor;
  readonly disabled?: boolean | undefined;
  readonly onHighlightSelection?: ((input: { readonly quote: string; readonly color: HighlightColor }) => void) | undefined;
  readonly onCreateHighlight?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: HighlightColor;
    readonly noteMarkdown?: string | undefined;
  }) => void) | undefined;
  readonly onAskAgent?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly onExtractBlockToDocument?: ((payload: {
    readonly markdown: string;
    readonly titleHint: string;
    readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
  }) => void) | undefined;
  readonly onOpenAiMenu: () => void;
}

/**
 * Streamlined 9-slot floating selection toolbar (Linear-density):
 * `[Block ▾] | [B] [I] [S] [</>] | [Link] [Highlight/Note] | [AI ▾] [⋯]`
 * The combined highlight/note entry opens one compact panel: five color swatches, a clear action,
 * and an optional one-line note that submits with Enter. Secondary formatting (Underline, Inline
 * Math, Extract-to-Doc) lives inside `⋯`.
 */
export function EditorBubbleMenu({
  editor,
  disabled = false,
  onHighlightSelection,
  onCreateHighlight,
  onAskAgent,
  onExtractBlockToDocument,
  onOpenAiMenu,
}: EditorBubbleMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const scrollTarget = useEditorScrollTarget(editor);
  const bubbleMenuPortalTarget = useBubbleMenuPortalTarget(editor);
  useInstantBubbleScrollSync(editor, BUBBLE_MENU_PLUGIN_KEYS.selection, scrollTarget, !disabled);
  const { drawer, setDrawer, drawerKind, bubbleOptions, shouldShowBubble } =
    useSelectionBubbleController(editor, disabled, scrollTarget);

  const editorState = useBubbleMenuEditorState(editor);
  const currentBlockLabel = t(editorState.blockLabelKey);
  const [highlightColor, setHighlightColor] = useState<HighlightColor>("amber");

  const applyHighlight = (color: HighlightColor, highlightNote: string): void => {
    const anchor = extractSelectionAnchorWithContext(editor, " ");
    if (!anchor) {
      setDrawer(CLOSED_BUBBLE_DRAWER);
      return;
    }
    const noteMarkdown = highlightNote.trim();
    if (onCreateHighlight) {
      onCreateHighlight({
        quote: anchor.quote,
        prefixContext: anchor.prefixContext,
        suffixContext: anchor.suffixContext,
        color,
        noteMarkdown: noteMarkdown.length > 0 ? noteMarkdown : undefined,
      });
    } else if (onHighlightSelection) {
      onHighlightSelection({ quote: anchor.quote, color });
    } else {
      editor.chain().focus().setMark("inkadeHighlight", { color }).run();
    }
    setDrawer(CLOSED_BUBBLE_DRAWER);
  };

  const handleClearHighlight = (): void => {
    editor.chain().focus().unsetMark("inkadeHighlight").run();
    setDrawer(CLOSED_BUBBLE_DRAWER);
  };

  return (
    <BubbleMenu
      appendTo={bubbleMenuPortalTarget}
      className="top-0 left-0 z-[var(--z-popup)]"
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
          if ((e.target as HTMLElement).tagName !== "INPUT") e.preventDefault();
        }}
      >
        <SelectionActionBar
          drawer={
            drawerKind === "highlight" ? (
              <BubbleHighlightPanel
                color={highlightColor}
                onApply={applyHighlight}
                onClear={handleClearHighlight}
                onClose={() => setDrawer(CLOSED_BUBBLE_DRAWER)}
                onColorChange={setHighlightColor}
                onCreateHighlight={onCreateHighlight}
              />
            ) : (
              <BubbleMenuDrawer
                drawer={drawer}
                editor={editor}
                hasActiveLink={editorState.link}
                onCreateHighlight={onCreateHighlight}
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
            setDrawer={setDrawer}
          />
        </SelectionActionBar>
      </div>
    </BubbleMenu>
  );
}
