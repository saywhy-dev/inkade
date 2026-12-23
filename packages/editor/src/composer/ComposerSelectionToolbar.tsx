"use client";

import { autoUpdate } from "@floating-ui/dom";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Separator } from "@inkade/ui";
import { HighlighterIcon, Link2Icon } from "@inkade/ui/icons";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { EditorPortal } from "../core/EditorPortal.tsx";
import { computeFloatingPortalPosition } from "../core/FloatingTriggerMenu.tsx";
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
const VIEWPORT_PADDING = 8;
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

function getComposerAnchorRect(editor: Editor, host: HTMLElement): DOMRect {
  const view = host.ownerDocument.defaultView;
  if (!editor.isDestroyed && !editor.state.selection.empty && view) {
    const sel = view.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const range = sel.getRangeAt(0);
      if (editor.view.dom.contains(range.commonAncestorContainer)) {
        const rect = range.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          return rect;
        }
      }
    }
  }
  return host.getBoundingClientRect();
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
  const anchorMarkerRef = useRef<HTMLSpanElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [portalAnchor, setPortalAnchor] = useState<HTMLElement | null>(null);
  const [resolvedPlacement, setResolvedPlacement] =
    useState<ComposerSelectionToolbarPlacement>(placement);
  const [coords, setCoords] = useState<{ readonly x: number; readonly y: number } | null>(null);

  useLayoutEffect(() => {
    const host =
      hostRef?.current ??
      anchorMarkerRef.current?.parentElement ??
      (editor.isDestroyed ? null : editor.view.dom);
    setPortalAnchor((prev) => (prev === host ? prev : host));
    const toolbar = toolbarRef.current;
    if (!host || !toolbar) return;

    const measuredHeight = toolbar.getBoundingClientRect().height || toolbar.offsetHeight;
    const nextPlacement = computeComposerSelectionToolbarPlacement({
      hostTop: host.getBoundingClientRect().top,
      boundaryTop: resolveClippingBoundaryTop(host),
      toolbarHeight: measuredHeight > 0 ? measuredHeight : FALLBACK_TOOLBAR_HEIGHT,
      preferred: placement,
    });
    setResolvedPlacement((prev) => (prev === nextPlacement ? prev : nextPlacement));

    let cancelled = false;
    const virtualEl = {
      getBoundingClientRect: (): DOMRect => getComposerAnchorRect(editor, host),
      contextElement: host,
    };
    const update = (): void => {
      if (cancelled || !host.isConnected || !toolbar.isConnected) return;
      computeFloatingPortalPosition({
        virtualEl,
        floatingEl: toolbar,
        placement: nextPlacement === "above" ? "top-start" : "bottom-start",
        offsetPx: 4,
        padding: VIEWPORT_PADDING,
        crossAxis: true,
        onPosition: ({ x, y, placement: computed }) => {
          if (cancelled) return;
          const computedSide: ComposerSelectionToolbarPlacement = computed.startsWith("top")
            ? "above"
            : "below";
          setResolvedPlacement((prev) => (prev === computedSide ? prev : computedSide));
          setCoords({ x, y });
        },
      });
    };

    update();
    const cleanup = autoUpdate(virtualEl, toolbar, update);
    return () => {
      cancelled = true;
      cleanup();
    };
  }, [editor, editorState, hostRef, linkEditOpen, placement]);

  useEffect(() => {
    if (!linkEditOpen) return;
    const ownerDoc = toolbarRef.current?.ownerDocument ?? hostRef?.current?.ownerDocument;
    if (!ownerDoc) return;
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (toolbarRef.current?.contains(target) || hostRef?.current?.contains(target)) {
        return;
      }
      onLinkEditOpenChange(false);
      onClearLinkError();
    };
    ownerDoc.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      ownerDoc.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [hostRef, linkEditOpen, onClearLinkError, onLinkEditOpenChange]);

  return (
    <>
      <span aria-hidden="true" className="hidden" ref={anchorMarkerRef} />
      <EditorPortal anchor={portalAnchor}>
        <div
          className="pointer-events-auto fixed z-[var(--z-popup)] flex max-w-[calc(100vw-1rem)] justify-start"
          data-inkade-ui-overlay="true"
          data-placement={resolvedPlacement}
          data-slot="composer-selection-toolbar"
          ref={toolbarRef}
          style={
            coords
              ? { top: `${coords.y}px`, left: `${coords.x}px`, visibility: "visible" }
              : { top: "-9999px", left: "-9999px", visibility: "hidden" }
          }
        >
          <SelectionActionBar
            drawer={
              linkEditOpen ? (
                <ComposerLinkEditorForm
                  error={linkError}
                  onCancel={() => {
                    onLinkEditOpenChange(false);
                    onClearLinkError();
                    if (!editor.isDestroyed) editor.chain().focus().run();
                  }}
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
      </EditorPortal>
    </>
  );
}
