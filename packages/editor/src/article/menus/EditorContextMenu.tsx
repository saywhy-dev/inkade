"use client";

import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { EditorPopoverSurface, Separator } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import { CheckSquareIcon, ExportIcon, ExternalLinkIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef } from "react";
import { useEventListener } from "usehooks-ts";
import { deriveExtractedDocTitle } from "../../core/editor-formatters.ts";
import { normalizeExternalUrl, parseInternalDocumentHref } from "../../core/url-utils.ts";
import { EditorTableContextItems } from "./editor-table-context-items.tsx";

export interface EditorContextMenuState {
  readonly x: number;
  readonly y: number;
  readonly href: string | null;
  readonly wikilinkTarget: string | null;
  readonly inTable?: boolean | undefined;
}

export interface EditorContextMenuProps {
  readonly editor: Editor;
  readonly menuState: EditorContextMenuState | null;
  readonly onClose: () => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: React.MouseEvent) => void) | undefined;
  readonly onExtractBlockToDocument?: ((payload: {
    readonly markdown: string;
    readonly titleHint: string;
    readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
  }) => void) | undefined;
}

interface ContextMenuPlacement {
  readonly left: number;
  readonly top: number;
  readonly maxHeight: number | undefined;
}

/** Viewport-safe anchor for the menu, estimated from the table/selection row count. */
function resolveContextMenuPlacement(menuState: EditorContextMenuState): ContextMenuPlacement {
  const menuHeightEstimate = menuState.inTable ? 560 : 160;
  if (typeof window === "undefined") {
    return { left: menuState.x, top: menuState.y, maxHeight: undefined };
  }
  const clampedLeft = Math.min(menuState.x, window.innerWidth - 228);
  const clampedTop = Math.min(menuState.y, Math.max(8, window.innerHeight - menuHeightEstimate));
  return {
    left: Math.max(8, clampedLeft),
    top: Math.max(8, clampedTop),
    maxHeight: Math.max(200, window.innerHeight - Math.max(8, clampedTop) - 12),
  };
}

/** Opens the right-clicked link/wikilink target through the host callback before closing. */
function activateContextMenuLink(
  menuState: EditorContextMenuState,
  handlers: Pick<EditorContextMenuProps, "onClose" | "onOpenDocument" | "onOpenWikilink">,
  event: React.MouseEvent,
): void {
  const { onClose, onOpenDocument, onOpenWikilink } = handlers;
  if (menuState.wikilinkTarget && onOpenWikilink) {
    onOpenWikilink(menuState.wikilinkTarget, event);
    onClose();
    return;
  }
  if (!menuState.href) {
    onClose();
    return;
  }
  const internalId = parseInternalDocumentHref(menuState.href);
  if (internalId && onOpenDocument) {
    onOpenDocument(internalId);
    onClose();
    return;
  }
  const safeUrl = normalizeExternalUrl(menuState.href);
  if (safeUrl && typeof window !== "undefined") {
    window.open(safeUrl, "_blank", "noopener,noreferrer");
  }
  onClose();
}

const CONTEXT_ITEM_CLASS =
  "flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent";

/**
 * Lightweight contextual action menu opened on right-clicking table cells, links, wikilinks, or
 * active text selections — replaces the giant floating table toolbar hovering over cells.
 */
export function EditorContextMenu({
  editor,
  menuState,
  onClose,
  onOpenDocument,
  onOpenWikilink,
  onExtractBlockToDocument,
}: EditorContextMenuProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEventListener("mousedown", (event) => {
    if (!menuState) return;
    if (menuRef.current && event.target instanceof Node && !menuRef.current.contains(event.target)) {
      onClose();
    }
  });

  useEventListener("keydown", (event) => {
    if (!menuState || event.key !== "Escape") return;
    event.preventDefault();
    onClose();
  });

  if (!menuState) return null;

  const { from, to, empty } = editor.state.selection;
  const placement = resolveContextMenuPlacement(menuState);
  const hasLinkTarget = Boolean(menuState.href || menuState.wikilinkTarget);
  const hasExtractTarget = Boolean(onExtractBlockToDocument) && !empty;

  return (
    <EditorPopoverSurface
      className="fixed z-[var(--z-popup)] max-h-[80vh] w-56 overflow-y-auto"
      data-slot="editor-context-menu"
      density="menu"
      role="menu"
      style={{
        left: `${placement.left}px`,
        top: `${placement.top}px`,
        ...(placement.maxHeight ? { maxHeight: `${placement.maxHeight}px` } : {}),
      }}
      surfaceRef={menuRef}
    >
      {menuState.inTable ? (
        <EditorTableContextItems editor={editor} onClose={onClose} />
      ) : null}

      {menuState.inTable && (hasLinkTarget || hasExtractTarget) ? (
        <Separator className="my-1" />
      ) : null}

      {hasLinkTarget && (
        <button
          className={CONTEXT_ITEM_CLASS}
          onClick={(event) =>
            activateContextMenuLink(menuState, { onClose, onOpenDocument, onOpenWikilink }, event)
          }
          role="menuitem"
          type="button"
        >
          <ExternalLinkIcon className="size-3.5 text-primary" />
          <span>{t("editor.contextOpenLink")}</span>
        </button>
      )}

      {!menuState.inTable ? (
        <button
          className={CONTEXT_ITEM_CLASS}
          onClick={() => {
            editor.chain().focus().toggleTaskList().run();
            onClose();
          }}
          role="menuitem"
          type="button"
        >
          <CheckSquareIcon className="size-3.5 text-muted-foreground" />
          <span>{t("editor.contextConvertToTask")}</span>
        </button>
      ) : null}

      {onExtractBlockToDocument && !empty && (
        <button
          className={CONTEXT_ITEM_CLASS}
          onClick={() => {
            const quote = editor.state.doc.textBetween(from, to, "\n").trim();
            if (quote) {
              onExtractBlockToDocument({
                markdown: quote,
                titleHint: deriveExtractedDocTitle(quote),
                replaceRange: { from, to },
              });
            }
            onClose();
          }}
          role="menuitem"
          type="button"
        >
          <ExportIcon className="size-3.5 text-muted-foreground" />
          <span>{t("editor.contextExtractSelection")}</span>
        </button>
      )}
    </EditorPopoverSurface>
  );
}
