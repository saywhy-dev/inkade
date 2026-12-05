"use client";

import { asDocumentId, safeDecodeUriComponent, type DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { EditorPopoverSurface } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import { CheckSquareIcon } from "@solar-icons/react/linear/check-square";
import { ExportIcon } from "@solar-icons/react/linear/export";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import type React from "react";
import { useRef } from "react";
import { useEventListener } from "usehooks-ts";
import { normalizeExternalUrl } from "../markdown-utils.ts";

export interface EditorContextMenuState {
  readonly x: number;
  readonly y: number;
  readonly href: string | null;
  readonly wikilinkTarget: string | null;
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

/**
 * Lightweight contextual action menu opened on right-clicking links, wikilinks, or active text selections
 * without hijacking browser native spellcheck on ordinary words.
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
  const clampedLeft =
    typeof window !== "undefined" ? Math.min(menuState.x, window.innerWidth - 220) : menuState.x;
  const clampedTop =
    typeof window !== "undefined" ? Math.min(menuState.y, window.innerHeight - 160) : menuState.y;

  const handleOpenLink = (e: React.MouseEvent): void => {
    if (menuState.wikilinkTarget && onOpenWikilink) {
      onOpenWikilink(menuState.wikilinkTarget, e);
      onClose();
      return;
    }
    if (!menuState.href) {
      onClose();
      return;
    }
    const internalMatch =
      /^\/docs\/([^/?#]+)|^inkade:\/\/doc\/([^/?#]+)/i.exec(menuState.href);
    const internalId = internalMatch
      ? safeDecodeUriComponent(internalMatch[1] ?? internalMatch[2] ?? "")
      : null;
    if (internalId && internalId !== "new" && onOpenDocument) {
      onOpenDocument(asDocumentId(internalId));
      onClose();
      return;
    }
    const safeUrl = normalizeExternalUrl(menuState.href);
    if (safeUrl && typeof window !== "undefined") {
      window.open(safeUrl, "_blank", "noopener,noreferrer");
    }
    onClose();
  };

  return (
    <EditorPopoverSurface
      className="fixed z-[var(--z-popup)] w-52"
      data-slot="editor-context-menu"
      density="menu"
      role="menu"
      style={{ left: `${Math.max(8, clampedLeft)}px`, top: `${Math.max(8, clampedTop)}px` }}
      surfaceRef={menuRef}
    >
      {(menuState.href || menuState.wikilinkTarget) && (
        <button
          className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
          onClick={handleOpenLink}
          role="menuitem"
          type="button"
        >
          <SquareTopDownIcon className="size-3.5 text-primary" />
          <span>{t("editor.contextOpenLink")}</span>
        </button>
      )}

      <button
        className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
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

      {onExtractBlockToDocument && !empty && (
        <button
          className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
          onClick={() => {
            const quote = editor.state.doc.textBetween(from, to, "\n").trim();
            if (quote) {
              const firstLine = (quote.split("\n")[0] ?? "").trim().replace(/^#+\s*/, "");
              onExtractBlockToDocument({
                markdown: quote,
                titleHint: firstLine.slice(0, 80),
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
