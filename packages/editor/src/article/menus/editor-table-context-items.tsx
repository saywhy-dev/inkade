"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { Separator } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowDownIcon,
  ArrowDownToLineIcon,
  ArrowLeftIcon,
  ArrowLeftToLineIcon,
  ArrowRightIcon,
  ArrowRightToLineIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  CheckSquareIcon,
  CopyIcon,
  FileSpreadsheetIcon,
  SortAscIcon,
  SortDescIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import {
  alignActiveTableColumn,
  computeActiveTableColumnStats,
  extractActiveTableMatrix,
  formatMatrixAsCsv,
  formatMatrixAsGfmMarkdown,
  moveActiveTableColumn,
  moveActiveTableRow,
  sortTableByActiveColumn,
} from "./table-actions.ts";

const ITEM_CLASS =
  "flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent";
const DANGER_ITEM_CLASS = `${ITEM_CLASS} text-destructive-text`;
const ICON_CLASS = "size-3.5 text-muted-foreground";

/** Runs a table command and dismisses the context menu in one gesture. */
type TableRun = (action: () => void) => void;

interface TableGroupProps {
  readonly editor: Editor;
  readonly run: TableRun;
}

function EditorTableGroupLabel({
  children,
}: {
  readonly children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      aria-hidden="true"
      className="px-2 pt-1.5 pb-0.5 text-[10px] font-semibold tracking-[0.08em] text-muted-foreground/70 uppercase"
      role="presentation"
    >
      {children}
    </div>
  );
}

function EditorTableInsertItems({ editor, run }: TableGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <button className={ITEM_CLASS} onClick={() => run(() => editor.chain().focus().addRowBefore().run())} role="menuitem" type="button">
        <ArrowUpToLineIcon className={ICON_CLASS} />
        <span>{t("editor.tableAddRowBefore")}</span>
      </button>
      <button className={ITEM_CLASS} onClick={() => run(() => editor.chain().focus().addRowAfter().run())} role="menuitem" type="button">
        <ArrowDownToLineIcon className={ICON_CLASS} />
        <span>{t("editor.tableAddRowAfter")}</span>
      </button>
      <button className={ITEM_CLASS} onClick={() => run(() => editor.chain().focus().addColumnBefore().run())} role="menuitem" type="button">
        <ArrowLeftToLineIcon className={ICON_CLASS} />
        <span>{t("editor.tableAddColBefore")}</span>
      </button>
      <button className={ITEM_CLASS} onClick={() => run(() => editor.chain().focus().addColumnAfter().run())} role="menuitem" type="button">
        <ArrowRightToLineIcon className={ICON_CLASS} />
        <span>{t("editor.tableAddColAfter")}</span>
      </button>
    </>
  );
}

function EditorTableMoveItems({ editor, run }: TableGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <button className={ITEM_CLASS} onClick={() => run(() => moveActiveTableRow(editor, "up"))} role="menuitem" type="button">
        <ArrowUpIcon className={ICON_CLASS} />
        <span>{t("editor.tableMoveRowUp")}</span>
      </button>
      <button className={ITEM_CLASS} onClick={() => run(() => moveActiveTableRow(editor, "down"))} role="menuitem" type="button">
        <ArrowDownIcon className={ICON_CLASS} />
        <span>{t("editor.tableMoveRowDown")}</span>
      </button>
      <button className={ITEM_CLASS} onClick={() => run(() => moveActiveTableColumn(editor, "left"))} role="menuitem" type="button">
        <ArrowLeftIcon className={ICON_CLASS} />
        <span>{t("editor.tableMoveColLeft")}</span>
      </button>
      <button className={ITEM_CLASS} onClick={() => run(() => moveActiveTableColumn(editor, "right"))} role="menuitem" type="button">
        <ArrowRightIcon className={ICON_CLASS} />
        <span>{t("editor.tableMoveColRight")}</span>
      </button>
    </>
  );
}

function EditorTableFormatItems({ editor, run }: TableGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <button className={ITEM_CLASS} onClick={() => run(() => alignActiveTableColumn(editor, "left"))} role="menuitem" type="button">
        <AlignLeftIcon className={ICON_CLASS} />
        <span>{t("editor.tableAlignLeft")}</span>
      </button>
      <button className={ITEM_CLASS} onClick={() => run(() => alignActiveTableColumn(editor, "center"))} role="menuitem" type="button">
        <AlignCenterIcon className={ICON_CLASS} />
        <span>{t("editor.tableAlignCenter")}</span>
      </button>
      <button className={ITEM_CLASS} onClick={() => run(() => alignActiveTableColumn(editor, "right"))} role="menuitem" type="button">
        <AlignRightIcon className={ICON_CLASS} />
        <span>{t("editor.tableAlignRight")}</span>
      </button>
      <button className={ITEM_CLASS} onClick={() => run(() => sortTableByActiveColumn(editor, "asc"))} role="menuitem" type="button">
        <SortAscIcon className={ICON_CLASS} />
        <span>{t("editor.tableSortAsc")}</span>
      </button>
      <button className={ITEM_CLASS} onClick={() => run(() => sortTableByActiveColumn(editor, "desc"))} role="menuitem" type="button">
        <SortDescIcon className={ICON_CLASS} />
        <span>{t("editor.tableSortDesc")}</span>
      </button>
      <button className={ITEM_CLASS} onClick={() => run(() => editor.chain().focus().toggleHeaderRow().run())} role="menuitem" type="button">
        <CheckSquareIcon className={ICON_CLASS} />
        <span>{t("editor.tableToggleHeader")}</span>
      </button>
    </>
  );
}

function EditorTableCopyItems({ editor, run }: TableGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const copyTable = (format: "markdown" | "csv"): void => {
    const matrix = extractActiveTableMatrix(editor);
    if (matrix.length === 0) return;
    const text = format === "markdown" ? formatMatrixAsGfmMarkdown(matrix) : formatMatrixAsCsv(matrix);
    void navigator.clipboard?.writeText(text);
  };
  const stats = computeActiveTableColumnStats(editor);

  return (
    <>
      {stats ? (
        <div
          className="mx-1 flex items-center gap-1.5 rounded-[var(--radius-menu-item)] bg-muted/40 px-2 py-1 text-[11px] tabular-nums text-muted-foreground"
          data-testid="table-column-stats"
          role="presentation"
        >
          <span>{t("editor.tableStatsFilled", { count: stats.filledCount })}</span>
          {stats.numeric ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{t("editor.tableStatsSum", { sum: stats.numeric.sum })}</span>
              <span aria-hidden="true">·</span>
              <span>{t("editor.tableStatsAvg", { avg: stats.numeric.avg })}</span>
            </>
          ) : null}
        </div>
      ) : null}
      <button className={ITEM_CLASS} onClick={() => run(() => copyTable("markdown"))} role="menuitem" type="button">
        <CopyIcon className={ICON_CLASS} />
        <span>{t("editor.tableCopyMarkdown")}</span>
      </button>
      <button className={ITEM_CLASS} onClick={() => run(() => copyTable("csv"))} role="menuitem" type="button">
        <FileSpreadsheetIcon className={ICON_CLASS} />
        <span>{t("editor.tableCopyCsv")}</span>
      </button>
    </>
  );
}

function EditorTableDangerItems({ editor, run }: TableGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <button className={DANGER_ITEM_CLASS} onClick={() => run(() => editor.chain().focus().deleteRow().run())} role="menuitem" type="button">
        <TrashIcon className="size-3.5" />
        <span>{t("editor.tableDeleteRow")}</span>
      </button>
      <button className={DANGER_ITEM_CLASS} onClick={() => run(() => editor.chain().focus().deleteColumn().run())} role="menuitem" type="button">
        <TrashIcon className="size-3.5" />
        <span>{t("editor.tableDeleteCol")}</span>
      </button>
      <button className={DANGER_ITEM_CLASS} onClick={() => run(() => editor.chain().focus().deleteTable().run())} role="menuitem" type="button">
        <TrashIcon className="size-3.5" />
        <span>{t("editor.tableDelete")}</span>
      </button>
    </>
  );
}

/** Full table command surface rendered inside the editor context menu when a cell is targeted. */
export function EditorTableContextItems({
  editor,
  onClose,
}: {
  readonly editor: Editor;
  readonly onClose: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const run: TableRun = (action) => {
    action();
    onClose();
  };
  return (
    <>
      <EditorTableGroupLabel>{t("editor.tableGroupInsert")}</EditorTableGroupLabel>
      <EditorTableInsertItems editor={editor} run={run} />
      <Separator className="my-1" />
      <EditorTableGroupLabel>{t("editor.tableGroupMove")}</EditorTableGroupLabel>
      <EditorTableMoveItems editor={editor} run={run} />
      <Separator className="my-1" />
      <EditorTableGroupLabel>{t("editor.tableGroupFormat")}</EditorTableGroupLabel>
      <EditorTableFormatItems editor={editor} run={run} />
      <Separator className="my-1" />
      <EditorTableGroupLabel>{t("editor.tableGroupCopy")}</EditorTableGroupLabel>
      <EditorTableCopyItems editor={editor} run={run} />
      <Separator className="my-1" />
      <EditorTableGroupLabel>{t("editor.tableGroupDanger")}</EditorTableGroupLabel>
      <EditorTableDangerItems editor={editor} run={run} />
    </>
  );
}
