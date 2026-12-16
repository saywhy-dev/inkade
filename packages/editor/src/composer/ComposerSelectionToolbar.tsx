"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Separator } from "@inkade/ui";
import { HighlighterIcon, Link2Icon } from "@inkade/ui/icons";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { SelectionActionBar } from "../core/SelectionActionBar.tsx";
import { ComposerLinkEditorForm } from "./ComposerLinkEditorForm.tsx";
import { ComposerMarkButtons, type ComposerSelectionEditorState } from "./ComposerMarkButtons.tsx";

export type ComposerSelectionToolbarPlacement = "above" | "below";

interface ComputeComposerSelectionToolbarPlacementInput {
  readonly hostTop: number;
  readonly boundaryTop: number;
  readonly toolbarHeight: number;
  readonly preferred: ComposerSelectionToolbarPlacement;
  readonly gap?: number | undefined;
}

export function computeComposerSelectionToolbarPlacement(
  input: ComputeComposerSelectionToolbarPlacementInput,
): ComposerSelectionToolbarPlacement {
  if (input.preferred === "below") return "below";
  const requiredHeadroom = input.toolbarHeight + (input.gap ?? 4);
  return input.hostTop - input.boundaryTop >= requiredHeadroom ? "above" : "below";
}

const VIEWPORT_SAFE_TOP = 8;
const FALLBACK_TOOLBAR_HEIGHT = 36;

function resolveClippingBoundaryTop(host: HTMLElement): number {
  const view = host.ownerDocument.defaultView;
  let boundaryTop = VIEWPORT_SAFE_TOP;
  let ancestor = host.parentElement;
  while (ancestor) {
    const overflowY = view?.getComputedStyle(ancestor).overflowY ?? "";
    if (/(auto|scroll|hidden|clip)/.test(overflowY)) {
      boundaryTop = Math.max(boundaryTop, ancestor.getBoundingClientRect().top);
    }
    ancestor = ancestor.parentElement;
  }
  return boundaryTop;
}

export interface ComposerSelectionToolbarProps {
  readonly editor: Editor;
  readonly placement?: ComposerSelectionToolbarPlacement | undefined;
  readonly hostRef?: React.RefObject<HTMLElement | null> | undefined;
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
  hostRef,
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
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [resolvedPlacement, setResolvedPlacement] =
    useState<ComposerSelectionToolbarPlacement>(placement);

  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    const host = hostRef?.current ?? toolbar.parentElement;
    if (!host) return;
    const measuredHeight = toolbar.getBoundingClientRect().height || toolbar.offsetHeight;
    const next = computeComposerSelectionToolbarPlacement({
      hostTop: host.getBoundingClientRect().top,
      boundaryTop: resolveClippingBoundaryTop(host),
      toolbarHeight: measuredHeight > 0 ? measuredHeight : FALLBACK_TOOLBAR_HEIGHT,
      preferred: placement,
    });
    setResolvedPlacement((prev) => (prev === next ? prev : next));
  }, [editorState, hostRef, placement]);

  return (
    <div
      className={
        resolvedPlacement === "above"
          ? "pointer-events-auto absolute bottom-[calc(100%+4px)] left-0 z-[var(--z-popup)] flex max-w-[calc(100vw-1rem)] justify-start"
          : "pointer-events-auto absolute top-[calc(100%+4px)] left-0 z-[var(--z-popup)] flex max-w-[calc(100vw-1rem)] justify-start"
      }
      data-placement={resolvedPlacement}
      data-slot="composer-selection-toolbar"
      ref={toolbarRef}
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
          size="icon-sm"
          type="button"
          variant={editorState.highlight ? "secondary" : "ghost"}
        >
          <HighlighterIcon className="size-4" />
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
          size="icon-sm"
          type="button"
          variant={editorState.link || linkEditOpen ? "secondary" : "ghost"}
        >
          <Link2Icon className="size-4" />
        </Button>
      </SelectionActionBar>
    </div>
  );
}
