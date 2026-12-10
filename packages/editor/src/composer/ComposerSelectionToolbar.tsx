"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Separator } from "@inkade/ui";
import { HighlighterIcon, Link2Icon } from "@inkade/ui/icons";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { SelectionActionBar } from "../core/SelectionActionBar.tsx";
import { ComposerLinkEditorForm } from "./ComposerLinkEditorForm.tsx";
import { ComposerMarkButtons, type ComposerSelectionEditorState } from "./ComposerMarkButtons.tsx";

export interface ComposerSelectionToolbarProps {
  readonly editor: Editor;
  readonly placement?: "above" | "below" | undefined;
  readonly editorState: ComposerSelectionEditorState;
  readonly linkEditOpen: boolean;
  readonly linkEditValue: string;
  readonly linkError: string | null;
  readonly onLinkEditOpenChange: (open: boolean) => void;
  readonly onLinkEditValueChange: (next: string) => void;
  readonly onClearLinkError: () => void;
  readonly onApplyLink: (e: React.FormEvent) => void;
}

export function ComposerSelectionToolbar({
  editor,
  placement = "below",
  editorState,
  linkEditOpen,
  linkEditValue,
  linkError,
  onLinkEditOpenChange,
  onLinkEditValueChange,
  onClearLinkError,
  onApplyLink,
}: ComposerSelectionToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className={
        placement === "above"
          ? "pointer-events-auto absolute -top-9 left-0 z-[var(--z-popup)] flex justify-start"
          : "pointer-events-auto absolute top-[calc(100%+4px)] left-0 z-[var(--z-popup)] flex justify-start"
      }
    >
      <SelectionActionBar
        drawer={
          linkEditOpen ? (
            <ComposerLinkEditorForm
              error={linkError}
              onClearError={onClearLinkError}
              onSubmit={onApplyLink}
              onValueChange={onLinkEditValueChange}
              value={linkEditValue}
            />
          ) : undefined
        }
        drawerOpen={linkEditOpen}
        morphKey={linkEditOpen ? "link" : "marks"}
        onMouseDown={(e) => {
          if (!(e.target instanceof HTMLInputElement)) {
            e.preventDefault();
          }
        }}
      >
        <ComposerMarkButtons editor={editor} editorState={editorState} />
        <Separator className="mx-0.5 h-4" orientation="vertical" />
        <Button
          aria-label={t("editor.bubbleHighlight")}
          aria-pressed={editorState.highlight}
          onClick={() =>
            editor.chain().focus().toggleMark("inkadeHighlight", { color: "amber" }).run()
          }
          size="icon-xs"
          type="button"
          variant={editorState.highlight ? "secondary" : "ghost"}
        >
          <HighlighterIcon className="size-3.5" />
        </Button>
        <Separator className="mx-0.5 h-4" orientation="vertical" />
        <Button
          aria-label={t("editor.linkEditAria")}
          aria-pressed={editorState.link}
          onClick={() => {
            onLinkEditValueChange(editorState.linkHref);
            onClearLinkError();
            onLinkEditOpenChange(!linkEditOpen);
          }}
          size="icon-xs"
          type="button"
          variant={editorState.link || linkEditOpen ? "secondary" : "ghost"}
        >
          <Link2Icon className="size-3.5" />
        </Button>
      </SelectionActionBar>
    </div>
  );
}
