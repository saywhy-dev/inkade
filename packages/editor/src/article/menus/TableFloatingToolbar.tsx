"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import type { Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { AlignHorizontalCenterIcon } from "@solar-icons/react/linear/align-horizontal-center";
import { AlignLeftIcon } from "@solar-icons/react/linear/align-left";
import { AlignRightIcon } from "@solar-icons/react/linear/align-right";
import { ArrowDownToLineIcon } from "@solar-icons/react/linear/arrow-down-to-line";
import { ArrowLeftToLineIcon } from "@solar-icons/react/linear/arrow-left-to-line";
import { ArrowRightToLineIcon } from "@solar-icons/react/linear/arrow-right-to-line";
import { ArrowUpToLineIcon } from "@solar-icons/react/linear/arrow-up-to-line";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { CopyIcon } from "@solar-icons/react/linear/copy";
import { FileSpreadsheetIcon } from "@solar-icons/react/linear/file-spreadsheet";
import { HighlighterIcon } from "@solar-icons/react/linear/highlighter";
import { Rows3Icon } from "@solar-icons/react/linear/rows-3";
import { SortFromBottomToTopIcon } from "@solar-icons/react/linear/sort-from-bottom-to-top";
import { SortFromTopToBottomIcon } from "@solar-icons/react/linear/sort-from-top-to-bottom";
import { TableCellsMergeIcon } from "@solar-icons/react/linear/table-cells-merge";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Separator, Toolbar } from "@inkade/ui";
import {
  BUBBLE_MENU_PLUGIN_KEYS,
  dispatchBubbleMenuMeta,
  getBubbleMenuPortalTarget,
  isEditorDragging,
  useEditorScrollTarget,
  useInstantBubbleScrollSync,
} from "./floating-menu-helpers.ts";
import {
  alignActiveTableColumn,
  computeActiveColumnNumericStats,
  extractActiveTableMatrix,
  formatMatrixAsCsv,
  formatMatrixAsGfmMarkdown,
  sortTableByActiveColumn,
  toggleActiveRowHighlight,
  type TableNumericStats,
} from "./table-actions.ts";

export interface TableFloatingToolbarProps {
  readonly editor: Editor;
  readonly disabled?: boolean | undefined;
}

export function TableFloatingToolbar({
  editor,
  disabled = false,
}: TableFloatingToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [numericStats, setNumericStats] = useState<TableNumericStats | null>(null);
  const [copiedMode, setCopiedMode] = useState<"markdown" | "csv" | null>(null);
  const scrollTarget = useEditorScrollTarget(editor);
  useInstantBubbleScrollSync(editor, BUBBLE_MENU_PLUGIN_KEYS.table, scrollTarget, !disabled);

  useEffect(() => {
    if (!disabled) return;
    dispatchBubbleMenuMeta(editor, BUBBLE_MENU_PLUGIN_KEYS.table, "hide");
  }, [disabled, editor]);

  const bubbleOptions = useMemo(
    () => ({
      strategy: "fixed" as const,
      placement: "top-start" as const,
      offset: 8,
      flip: true,
      shift: { padding: 8 },
      hide: true,
      ...(scrollTarget ? { scrollTarget } : {}),
    }),
    [scrollTarget],
  );

  const shouldShowBubble = useCallback(
    ({
      editor: ed,
      state,
    }: {
      readonly editor: Editor;
      readonly state: Editor["state"];
    }) => {
      if (disabled || !ed.isEditable || isEditorDragging(ed)) return false;
      if (!state.selection.empty) return false;
      return ed.isActive("table");
    },
    [disabled],
  );

  useEffect(() => {
    const syncStats = (): void => {
      if (editor.isDestroyed || !editor.isActive("table")) {
        setNumericStats((prev) => (prev === null ? prev : null));
        return;
      }
      const next = computeActiveColumnNumericStats(editor);
      setNumericStats((prev) => {
        if (prev === next) return prev;
        if (
          prev &&
          next &&
          prev.count === next.count &&
          prev.sum === next.sum &&
          prev.avg === next.avg
        ) {
          return prev;
        }
        return next;
      });
    };
    syncStats();
    editor.on("selectionUpdate", syncStats);
    editor.on("transaction", syncStats);
    return () => {
      editor.off("selectionUpdate", syncStats);
      editor.off("transaction", syncStats);
    };
  }, [editor]);

  const getTableVirtualElement = useCallback(() => {
    try {
      const { from } = editor.state.selection;
      const domAtPos = editor.view.domAtPos(from);
      const el =
        domAtPos.node instanceof HTMLElement
          ? domAtPos.node
          : domAtPos.node.parentElement;
      const tableEl = el?.closest("table");
      if (!tableEl) return null;
      return {
        getBoundingClientRect: () => tableEl.getBoundingClientRect(),
        contextElement: tableEl,
      };
    } catch {
      return null;
    }
  }, [editor]);

  const handleCopyTable = async (format: "markdown" | "csv"): Promise<void> => {
    const matrix = extractActiveTableMatrix(editor);
    if (matrix.length === 0) return;
    const text = format === "markdown" ? formatMatrixAsGfmMarkdown(matrix) : formatMatrixAsCsv(matrix);
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(text);
      }
      setCopiedMode(format);
      setTimeout(() => {
        setCopiedMode((prev) => (prev === format ? null : prev));
      }, 1500);
    } catch {
      // Ignore clipboard failures in restricted browser contexts.
    }
  };

  return (
    <BubbleMenu
      appendTo={getBubbleMenuPortalTarget}
      className="top-0 left-0 z-[var(--z-popup)]"
      editor={editor}
      getReferencedVirtualElement={getTableVirtualElement}
      options={bubbleOptions}
      pluginKey={BUBBLE_MENU_PLUGIN_KEYS.table}
      resizeDelay={0}
      shouldShow={shouldShowBubble}
      updateDelay={24}
    >
      <Toolbar
        aria-label={t("editor.tableToolbarAria")}
        className="not-typeset z-[var(--z-popup)] flex max-w-[calc(100vw-24px)] flex-wrap items-center gap-0.5 rounded-[var(--radius-menu)] border border-[var(--border-overlay)] bg-popover/98 p-1 text-popover-foreground shadow-[var(--inkade-shadow-overlay)] backdrop-blur-md"
        data-inkade-ui-overlay="true"
        data-slot="editor-table-toolbar"
        data-testid="editor-table-toolbar"
        onMouseDown={(e) => e.preventDefault()}
      >
        <Button
          aria-label={t("editor.tableAddRowBefore")}
          onClick={() => editor.chain().focus().addRowBefore().run()}
          size="icon-xs"
          title={t("editor.tableAddRowBefore")}
          type="button"
          variant="ghost"
        >
          <ArrowUpToLineIcon className="size-3.5" />
        </Button>
        <Button
          aria-label={t("editor.tableAddRowAfter")}
          onClick={() => editor.chain().focus().addRowAfter().run()}
          size="icon-xs"
          title={t("editor.tableAddRowAfter")}
          type="button"
          variant="ghost"
        >
          <ArrowDownToLineIcon className="size-3.5" />
        </Button>
        <Button
          aria-label={t("editor.tableDeleteRow")}
          className="h-6 px-1.5"
          onClick={() => editor.chain().focus().deleteRow().run()}
          size="xs"
          title={t("editor.tableDeleteRow")}
          type="button"
          variant="ghost"
        >
          <Rows3Icon className="size-3.5 text-muted-foreground" />
          <CloseIcon className="size-3 text-destructive-text" />
        </Button>

        <Separator className="mx-0.5 h-4" orientation="vertical" />

        <Button
          aria-label={t("editor.tableAddColBefore")}
          onClick={() => editor.chain().focus().addColumnBefore().run()}
          size="icon-xs"
          title={t("editor.tableAddColBefore")}
          type="button"
          variant="ghost"
        >
          <ArrowLeftToLineIcon className="size-3.5" />
        </Button>
        <Button
          aria-label={t("editor.tableAddColAfter")}
          onClick={() => editor.chain().focus().addColumnAfter().run()}
          size="icon-xs"
          title={t("editor.tableAddColAfter")}
          type="button"
          variant="ghost"
        >
          <ArrowRightToLineIcon className="size-3.5" />
        </Button>
        <Button
          aria-label={t("editor.tableDeleteCol")}
          onClick={() => editor.chain().focus().deleteColumn().run()}
          size="xs"
          title={t("editor.tableDeleteCol")}
          type="button"
          variant="ghost"
        >
          <TableCellsMergeIcon className="size-3.5 text-muted-foreground" />
          <CloseIcon className="size-3 text-destructive-text" />
        </Button>

        <Separator className="mx-0.5 h-4" orientation="vertical" />

        <Button
          aria-label={t("editor.tableSortAsc")}
          onClick={() => sortTableByActiveColumn(editor, "asc")}
          size="icon-xs"
          title={t("editor.tableSortAsc")}
          type="button"
          variant="ghost"
        >
          <SortFromBottomToTopIcon className="size-3.5" />
        </Button>
        <Button
          aria-label={t("editor.tableSortDesc")}
          onClick={() => sortTableByActiveColumn(editor, "desc")}
          size="icon-xs"
          title={t("editor.tableSortDesc")}
          type="button"
          variant="ghost"
        >
          <SortFromTopToBottomIcon className="size-3.5" />
        </Button>
        <Button
          aria-label={t("editor.tableAlignLeft")}
          onClick={() => alignActiveTableColumn(editor, "left")}
          size="icon-xs"
          title={t("editor.tableAlignLeft")}
          type="button"
          variant="ghost"
        >
          <AlignLeftIcon className="size-3.5" />
        </Button>
        <Button
          aria-label={t("editor.tableAlignCenter")}
          onClick={() => alignActiveTableColumn(editor, "center")}
          size="icon-xs"
          title={t("editor.tableAlignCenter")}
          type="button"
          variant="ghost"
        >
          <AlignHorizontalCenterIcon className="size-3.5" />
        </Button>
        <Button
          aria-label={t("editor.tableAlignRight")}
          onClick={() => alignActiveTableColumn(editor, "right")}
          size="icon-xs"
          title={t("editor.tableAlignRight")}
          type="button"
          variant="ghost"
        >
          <AlignRightIcon className="size-3.5" />
        </Button>
        <Button
          aria-label={t("editor.tableCellHighlight")}
          onClick={() => toggleActiveRowHighlight(editor)}
          size="icon-xs"
          title={t("editor.tableCellHighlight")}
          type="button"
          variant="ghost"
        >
          <HighlighterIcon className="size-3.5" />
        </Button>

        <Separator className="mx-0.5 h-4" orientation="vertical" />

        <Button
          aria-label={t("editor.tableCopyMarkdown")}
          onClick={() => void handleCopyTable("markdown")}
          size="icon-xs"
          title={t("editor.tableCopyMarkdown")}
          type="button"
          variant="ghost"
        >
          {copiedMode === "markdown" ? (
            <CheckIcon className="size-3.5 text-success-text" />
          ) : (
            <CopyIcon className="size-3.5" />
          )}
        </Button>
        <Button
          aria-label={t("editor.tableCopyCsv")}
          onClick={() => void handleCopyTable("csv")}
          size="icon-xs"
          title={t("editor.tableCopyCsv")}
          type="button"
          variant="ghost"
        >
          {copiedMode === "csv" ? (
            <CheckIcon className="size-3.5 text-success-text" />
          ) : (
            <FileSpreadsheetIcon className="size-3.5" />
          )}
        </Button>

        <Button
          aria-label={t("editor.tableToggleHeader")}
          onClick={() => editor.chain().focus().toggleHeaderRow().run()}
          size="xs"
          title={t("editor.tableToggleHeader")}
          type="button"
          variant="ghost"
        >
          {t("editor.tableToggleHeader")}
        </Button>

        <Button
          aria-label={t("editor.tableDelete")}
          onClick={() => editor.chain().focus().deleteTable().run()}
          size="icon-xs"
          title={t("editor.tableDelete")}
          type="button"
          variant="ghost"
        >
          <TrashBinMinimalisticIcon className="size-3.5 text-destructive-text" />
        </Button>

        {numericStats && (
          <span
            className="ml-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums"
            data-testid="table-numeric-summary"
          >
            {t("editor.tableNumericSummary", {
              count: numericStats.count,
              sum: numericStats.sum,
              avg: numericStats.avg,
            })}
          </span>
        )}
      </Toolbar>
    </BubbleMenu>
  );
}
