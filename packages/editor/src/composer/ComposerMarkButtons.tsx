"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { INLINE_MARK_ACTIONS } from "../core/editor-actions.ts";

export interface ComposerSelectionEditorState {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strike: boolean;
  readonly code: boolean;
  readonly highlight: boolean;
  readonly link: boolean;
  readonly linkHref: string;
}

const PRIMARY_MARKS = INLINE_MARK_ACTIONS.filter((action) => action.id !== "underline");
const UNDERLINE_MARK = INLINE_MARK_ACTIONS.find((action) => action.id === "underline");

/** Inline-mark toggles for the composer selection toolbar (bold/italic/strike/code + underline). */
export function ComposerMarkButtons({
  editor,
  editorState,
}: {
  readonly editor: Editor;
  readonly editorState: ComposerSelectionEditorState;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const UnderlineIcon = UNDERLINE_MARK?.icon;
  return (
    <>
      {PRIMARY_MARKS.map((action) => {
        const Icon = action.icon;
        const isActive = editorState[action.id];
        return (
          <Button
            aria-label={t(action.labelKey)}
            aria-pressed={isActive}
            key={action.id}
            onClick={() => action.toggle(editor)}
            size="icon-xs"
            type="button"
            variant={isActive ? "secondary" : "ghost"}
          >
            <Icon className="size-3.5" />
          </Button>
        );
      })}
      {UNDERLINE_MARK && UnderlineIcon ? (
        <Button
          aria-label={t(UNDERLINE_MARK.labelKey)}
          aria-pressed={editorState.underline}
          onClick={() => UNDERLINE_MARK.toggle(editor)}
          size="icon-xs"
          type="button"
          variant={editorState.underline ? "secondary" : "ghost"}
        >
          <UnderlineIcon className="size-3.5" />
        </Button>
      ) : null}
    </>
  );
}
