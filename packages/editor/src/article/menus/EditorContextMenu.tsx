"use client";

import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { EditorPopoverSurface, Separator } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowDownToLineIcon,
  ArrowLeftToLineIcon,
  ArrowRightToLineIcon,
  ArrowUpToLineIcon,
  CheckSquareIcon,
  CopyIcon,
  ExportIcon,
  ExternalLinkIcon,
  FileSpreadsheetIcon,
  SortAscIcon,
  SortDescIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useRef } from "react";
import { useEventListener } from "usehooks-ts";
import { deriveExtractedDocTitle } from "../../core/editor-formatters.ts";
import { normalizeExternalUrl, parseInternalDocumentHref } from "../../core/url-utils.ts";
import {
  alignActiveTableColumn,
  extractActiveTableMatrix,
  formatMatrixAsCsv,
  formatMatrixAsGfmMarkdown,
  sortTableByActiveColumn,
} from "./table-actions.ts";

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

function EditorTableContextItems({
  editor,
  onClose,
}: {
  readonly editor: Editor;
  readonly onClose: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const runAndClose = (fn: () => void): void => {
    fn();
    onClose();
  };
  const copyTable = (format: "markdown" | "csv"): void => {
    const matrix = extractActiveTableMatrix(editor);
    if (matrix.length > 0) {
      const text =
        format === "markdown" ? formatMatrixAsGfmMarkdown(matrix) : formatMatrixAsCsv(matrix);
      void navigator.clipboard?.writeText(text);
    }
    onClose();
  };

  const itemClass =
    "flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent";

  return (
    <>
      <button className={itemClass} onClick={() => runAndClose(() => editor.chain().focus().addRowBefore().run())} role="menuitem" type="button">
        <ArrowUpToLineIcon className="size-3.5 text-muted-foreground" />
        <span>{t("editor.tableAddRowBefore")}</span>
      </button>
      <button className={itemClass} onClick={() => runAndClose(() => editor.chain().focus().addRowAfter().run())} role="menuitem" type="button">
        <ArrowDownToLineIcon className="size-3.5 text-muted-foreground" />
        <span>{t("editor.tableAddRowAfter")}</span>
      </button>
      <button className={itemClass} onClick={() => runAndClose(() => editor.chain().focus().addColumnBefore().run())} role="menuitem" type="button">
        <ArrowLeftToLineIcon className="size-3.5 text-muted-foreground" />
        <span>{t("editor.tableAddColBefore")}</span>
      </button>
      <button className={itemClass} onClick={() => runAndClose(() => editor.chain().focus().addColumnAfter().run())} role="menuitem" type="button">
        <ArrowRightToLineIcon className="size-3.5 text-muted-foreground" />
        <span>{t("editor.tableAddColAfter")}</span>
      </button>
      <Separator className="my-1" />
      <button className={itemClass} onClick={() => runAndClose(() => alignActiveTableColumn(editor, "left"))} role="menuitem" type="button">
        <AlignLeftIcon className="size-3.5 text-muted-foreground" />
        <span>{t("editor.tableAlignLeft")}</span>
      </button>
      <button className={itemClass} onClick={() => runAndClose(() => alignActiveTableColumn(editor, "center"))} role="menuitem" type="button">
        <AlignCenterIcon className="size-3.5 text-muted-foreground" />
        <span>{t("editor.tableAlignCenter")}</span>
      </button>
      <button className={itemClass} onClick={() => runAndClose(() => alignActiveTableColumn(editor, "right"))} role="menuitem" type="button">
        <AlignRightIcon className="size-3.5 text-muted-foreground" />
        <span>{t("editor.tableAlignRight")}</span>
      </button>
      <button className={itemClass} onClick={() => runAndClose(() => sortTableByActiveColumn(editor, "asc"))} role="menuitem" type="button">
        <SortAscIcon className="size-3.5 text-muted-foreground" />
        <span>{t("editor.tableSortAsc")}</span>
      </button>
      <button className={itemClass} onClick={() => runAndClose(() => sortTableByActiveColumn(editor, "desc"))} role="menuitem" type="button">
        <SortDescIcon className="size-3.5 text-muted-foreground" />
        <span>{t("editor.tableSortDesc")}</span>
      </button>
      <button className={itemClass} onClick={() => runAndClose(() => editor.chain().focus().toggleHeaderRow().run())} role="menuitem" type="button">
        <CheckSquareIcon className="size-3.5 text-muted-foreground" />
        <span>{t("editor.tableToggleHeader")}</span>
      </button>
      <Separator className="my-1" />
      <button className={itemClass} onClick={() => copyTable("markdown")} role="menuitem" type="button">
        <CopyIcon className="size-3.5 text-muted-foreground" />
        <span>{t("editor.tableCopyMarkdown")}</span>
      </button>
      <button className={itemClass} onClick={() => copyTable("csv")} role="menuitem" type="button">
        <FileSpreadsheetIcon className="size-3.5 text-muted-foreground" />
        <span>{t("editor.tableCopyCsv")}</span>
      </button>
      <Separator className="my-1" />
      <button className={`${itemClass} text-destructive-text`} onClick={() => runAndClose(() => editor.chain().focus().deleteRow().run())} role="menuitem" type="button">
        <TrashIcon className="size-3.5" />
        <span>{t("editor.tableDeleteRow")}</span>
      </button>
      <button className={`${itemClass} text-destructive-text`} onClick={() => runAndClose(() => editor.chain().focus().deleteColumn().run())} role="menuitem" type="button">
        <TrashIcon className="size-3.5" />
        <span>{t("editor.tableDeleteCol")}</span>
      </button>
      <button className={`${itemClass} text-destructive-text`} onClick={() => runAndClose(() => editor.chain().focus().deleteTable().run())} role="menuitem" type="button">
        <TrashIcon className="size-3.5" />
        <span>{t("editor.tableDelete")}</span>
      </button>
    </>
  );
}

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
  const menuHeightEstimate = menuState.inTable ? 420 : 160;
  const clampedLeft =
    typeof window !== "undefined" ? Math.min(menuState.x, window.innerWidth - 228) : menuState.x;
  const clampedTop =
    typeof window !== "undefined"
      ? Math.min(menuState.y, Math.max(8, window.innerHeight - menuHeightEstimate))
      : menuState.y;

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
  };

  return (
    <EditorPopoverSurface
      className="fixed z-[var(--z-popup)] max-h-[80vh] w-56 overflow-y-auto"
      data-slot="editor-context-menu"
      density="menu"
      role="menu"
      style={{ left: `${Math.max(8, clampedLeft)}px`, top: `${Math.max(8, clampedTop)}px` }}
      surfaceRef={menuRef}
    >
      {menuState.inTable ? (
        <EditorTableContextItems editor={editor} onClose={onClose} />
      ) : null}

      {menuState.inTable && (menuState.href || menuState.wikilinkTarget || (!empty && onExtractBlockToDocument)) ? (
        <Separator className="my-1" />
      ) : null}

      {(menuState.href || menuState.wikilinkTarget) && (
        <button
          className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
          onClick={handleOpenLink}
          role="menuitem"
          type="button"
        >
          <ExternalLinkIcon className="size-3.5 text-primary" />
          <span>{t("editor.contextOpenLink")}</span>
        </button>
      )}

      {!menuState.inTable ? (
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
      ) : null}

      {onExtractBlockToDocument && !empty && (
        <button
          className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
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
