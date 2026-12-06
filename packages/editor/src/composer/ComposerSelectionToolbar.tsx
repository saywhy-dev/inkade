"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { Button, EditorPopoverSurface, Input } from "@inkade/ui";
import { CheckIcon, HighlighterIcon, Link2Icon } from "@inkade/ui/icons";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { INLINE_MARK_ACTIONS } from "../core/editor-actions.ts";
import { SelectionActionBar } from "../core/SelectionActionBar.tsx";

export interface ComposerSelectionToolbarProps {
  readonly editor: Editor;
  readonly placement?: "above" | "below" | undefined;
  readonly editorState: {
    readonly bold: boolean;
    readonly italic: boolean;
    readonly underline: boolean;
    readonly strike: boolean;
    readonly code: boolean;
    readonly highlight: boolean;
    readonly link: boolean;
    readonly linkHref: string;
  };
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
            <EditorPopoverSurface className="w-72" density="panel">
              <form className="flex flex-col gap-1" onSubmit={onApplyLink}>
                <div className="flex items-center gap-1.5">
                  <Input
                    autoFocus
                    className="h-7 flex-1 text-xs"
                    onChange={(ev) => {
                      onClearLinkError();
                      onLinkEditValueChange(ev.target.value);
                    }}
                    placeholder={t("editor.bubbleLinkPlaceholder")}
                    value={linkEditValue}
                  />
                  <Button size="icon-xs" type="submit" variant="default">
                    <CheckIcon className="size-3.5" />
                  </Button>
                </div>
                {linkError && (
                  <p className="text-[11px] text-destructive-text">{linkError}</p>
                )}
              </form>
            </EditorPopoverSurface>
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
        {INLINE_MARK_ACTIONS.map((action) => {
          const Icon = action.icon;
          const isActive = editorState[action.id];
          return (
            <Button
              aria-label={t(action.labelKey)}
              aria-pressed={isActive}
              key={action.id}
              onClick={() => action.toggle(editor)}
              size="icon-xs"
              title={t(action.labelKey)}
              type="button"
              variant={isActive ? "secondary" : "ghost"}
            >
              <Icon className="size-3.5" />
            </Button>
          );
        })}
        <Button
          aria-label={t("editor.bubbleHighlight")}
          aria-pressed={editorState.highlight}
          onClick={() =>
            editor.chain().focus().toggleMark("inkadeHighlight", { color: "amber" }).run()
          }
          size="icon-xs"
          title={t("editor.bubbleHighlight")}
          type="button"
          variant={editorState.highlight ? "secondary" : "ghost"}
        >
          <HighlighterIcon className="size-3.5" />
        </Button>
        <Button
          aria-label={t("editor.linkEditAria")}
          aria-pressed={editorState.link}
          onClick={() => {
            onLinkEditValueChange(editorState.linkHref);
            onClearLinkError();
            onLinkEditOpenChange(!linkEditOpen);
          }}
          size="icon-xs"
          title={t("editor.linkEditAria")}
          type="button"
          variant={editorState.link || linkEditOpen ? "secondary" : "ghost"}
        >
          <Link2Icon className="size-3.5" />
        </Button>
      </SelectionActionBar>
    </div>
  );
}
