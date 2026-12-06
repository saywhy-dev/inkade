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
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Button, Separator, Toolbar } from "@inkade/ui";
import { useCopyFeedback, type InkadeTranslationKey } from "../../core/editor-formatters.ts";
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

interface TableActionButtonSpec {
  readonly id: string;
  readonly labelKey: InkadeTranslationKey;
  readonly run: (editor: Editor) => void;
  readonly icon: React.ReactElement;
  readonly className?: string | undefined;
}

const TABLE_TOOLBAR_GROUPS: readonly (readonly TableActionButtonSpec[])[] = [
  [
    {
      id: "addRowBefore",
      labelKey: "editor.tableAddRowBefore",
      run: (ed) => ed.chain().focus().addRowBefore().run(),
      icon: <ArrowUpToLineIcon className="size-3.5" />,
    },
    {
      id: "addRowAfter",
      labelKey: "editor.tableAddRowAfter",
      run: (ed) => ed.chain().focus().addRowAfter().run(),
      icon: <ArrowDownToLineIcon className="size-3.5" />,
    },
    {
      id: "deleteRow",
      labelKey: "editor.tableDeleteRow",
      run: (ed) => ed.chain().focus().deleteRow().run(),
      className: "h-6 px-1.5",
      icon: (
        <>
          <Rows3Icon className="size-3.5 text-muted-foreground" />
          <CloseIcon className="size-3 text-destructive-text" />
        </>
      ),
    },
  ],
  [
    {
      id: "addColBefore",
      labelKey: "editor.tableAddColBefore",
      run: (ed) => ed.chain().focus().addColumnBefore().run(),
      icon: <ArrowLeftToLineIcon className="size-3.5" />,
    },
    {
      id: "addColAfter",
      labelKey: "editor.tableAddColAfter",
      run: (ed) => ed.chain().focus().addColumnAfter().run(),
      icon: <ArrowRightToLineIcon className="size-3.5" />,
    },
    {
      id: "deleteCol",
      labelKey: "editor.tableDeleteCol",
      run: (ed) => ed.chain().focus().deleteColumn().run(),
      className: "px-1.5",
      icon: (
        <>
          <TableCellsMergeIcon className="size-3.5 text-muted-foreground" />
          <CloseIcon className="size-3 text-destructive-text" />
        </>
      ),
    },
  ],
  [
    {
      id: "sortAsc",
      labelKey: "editor.tableSortAsc",
      run: (ed) => sortTableByActiveColumn(ed, "asc"),
      icon: <SortFromBottomToTopIcon className="size-3.5" />,
    },
    {
      id: "sortDesc",
      labelKey: "editor.tableSortDesc",
      run: (ed) => sortTableByActiveColumn(ed, "desc"),
      icon: <SortFromTopToBottomIcon className="size-3.5" />,
    },
    {
      id: "alignLeft",
      labelKey: "editor.tableAlignLeft",
      run: (ed) => alignActiveTableColumn(ed, "left"),
      icon: <AlignLeftIcon className="size-3.5" />,
    },
    {
      id: "alignCenter",
      labelKey: "editor.tableAlignCenter",
      run: (ed) => alignActiveTableColumn(ed, "center"),
      icon: <AlignHorizontalCenterIcon className="size-3.5" />,
    },
    {
      id: "alignRight",
      labelKey: "editor.tableAlignRight",
      run: (ed) => alignActiveTableColumn(ed, "right"),
      icon: <AlignRightIcon className="size-3.5" />,
    },
    {
      id: "rowHighlight",
      labelKey: "editor.tableCellHighlight",
      run: (ed) => toggleActiveRowHighlight(ed),
      icon: <HighlighterIcon className="size-3.5" />,
    },
  ],
];

export function TableFloatingToolbar({
  editor,
  disabled = false,
}: TableFloatingToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [numericStats, setNumericStats] = useState<TableNumericStats | null>(null);
  const markdownCopy = useCopyFeedback(1500);
  const csvCopy = useCopyFeedback(1500);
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
    try {
      const matrix = extractActiveTableMatrix(editor);
      if (matrix.length === 0) return;
      const text =
        format === "markdown" ? formatMatrixAsGfmMarkdown(matrix) : formatMatrixAsCsv(matrix);
      if (format === "markdown") {
        csvCopy.reset();
        await markdownCopy.copyText(text);
      } else {
        markdownCopy.reset();
        await csvCopy.copyText(text);
      }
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
        {TABLE_TOOLBAR_GROUPS.map((group, groupIndex) => (
          <Fragment key={group[0]?.id ?? groupIndex}>
            {group.map((action) => (
              <Button
                aria-label={t(action.labelKey)}
                className={action.className}
                key={action.id}
                onClick={() => action.run(editor)}
                size={action.className ? "xs" : "icon-xs"}
                title={t(action.labelKey)}
                type="button"
                variant="ghost"
              >
                {action.icon}
              </Button>
            ))}
            <Separator className="mx-0.5 h-4" orientation="vertical" />
          </Fragment>
        ))}

        <Button
          aria-label={t("editor.tableCopyMarkdown")}
          onClick={() => void handleCopyTable("markdown")}
          size="icon-xs"
          title={t("editor.tableCopyMarkdown")}
          type="button"
          variant="ghost"
        >
          {markdownCopy.copied ? (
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
          {csvCopy.copied ? (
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
