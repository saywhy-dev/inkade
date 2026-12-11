"use client";

import { useEditorState, type Editor } from "@tiptap/react";
import { ARTICLE_BLOCK_TYPES } from "../../core/editor-actions.ts";
import type { InkadeTranslationKey } from "../../core/editor-formatters.ts";

/** Blocks offered in the bubble menu's "turn into" list (paragraph is the neutral default). */
const BUBBLE_LABEL_BLOCK_SPECS = ARTICLE_BLOCK_TYPES.filter(
  (spec) => spec.includeInBubbleTurn && spec.target !== "paragraph",
);

export interface BubbleMenuEditorState {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strike: boolean;
  readonly code: boolean;
  readonly link: boolean;
  readonly linkHref: string;
  readonly highlight: boolean;
  readonly taskItem?: boolean | undefined;
  readonly blockLabelKey: InkadeTranslationKey;
}

/** Subscribes the bubble menu to just the marks/link/highlight state it actually renders. */
export function useBubbleMenuEditorState(editor: Editor): BubbleMenuEditorState {
  return useEditorState({
    editor,
    selector: (ctx) => {
      const matchedSpec = BUBBLE_LABEL_BLOCK_SPECS.find((spec) => spec.isActive(ctx.editor));
      return {
        bold: ctx.editor.isActive("bold"),
        italic: ctx.editor.isActive("italic"),
        underline: ctx.editor.isActive("underline"),
        strike: ctx.editor.isActive("strike"),
        code: ctx.editor.isActive("code"),
        link: ctx.editor.isActive("link"),
        linkHref: String(ctx.editor.getAttributes("link").href ?? ""),
        highlight: ctx.editor.isActive("inkadeHighlight"),
        taskItem: ctx.editor.isActive("taskItem"),
        blockLabelKey: matchedSpec?.bubbleLabelKey ?? ("editor.bubbleTurnParagraph" as const),
      };
    },
  });
}
