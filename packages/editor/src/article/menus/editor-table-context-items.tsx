"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { cn, EditorPopoverSurface, inkadeNotifier, Separator } from "@inkade/ui";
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
  ChevronRightIcon,
  CopyIcon,
  FileSpreadsheetIcon,
  MoveIcon,
  SlidersHorizontalIcon,
  SortAscIcon,
  SortDescIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { EditorPortal } from "../../core/EditorPortal.tsx";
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

const ITEM_CLASS_DESKTOP =
  "flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent";
const ITEM_CLASS_MOBILE =
  "flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-[var(--radius-menu-item)] px-2.5 py-1.5 text-left text-[13px] text-foreground transition-colors active:bg-accent";
const ICON_CLASS = "size-3.5 shrink-0 text-muted-foreground";
const SUBMENU_WIDTH = 176;
const SUBMENU_CLOSE_DELAY_MS = 110;

type TableSubmenuId = "move" | "format" | "copy" | null;
type TableRun = (action: () => void) => void;

interface SubmenuPlacement {
  readonly left: number;
  readonly top: number;
}

/** Computes viewport-safe fixed coordinates for desktop table submenus (flips left/up near edges). */
export function resolveTableSubmenuPlacement(
  triggerRect: Pick<DOMRect, "left" | "right" | "top">,
  viewport: { readonly width: number; readonly height: number },
  itemCount: number,
): SubmenuPlacement {
  const estimatedHeight = itemCount * 30 + 20;
  const fitsRight = triggerRect.right + 4 + SUBMENU_WIDTH <= viewport.width - 12;
  const left = fitsRight
    ? triggerRect.right + 4
    : Math.max(12, triggerRect.left - SUBMENU_WIDTH - 4);
  const top = Math.max(12, Math.min(triggerRect.top - 4, viewport.height - estimatedHeight - 16));
  return { left, top };
}

function itemClass(isMobile: boolean, variant: "default" | "danger" = "default"): string {
  const base = isMobile ? ITEM_CLASS_MOBILE : ITEM_CLASS_DESKTOP;
  return variant === "danger" ? `${base} text-destructive-text` : base;
}

function EditorTableMoveSubItems({
  editor,
  isMobile,
  run,
}: {
  readonly editor: Editor;
  readonly isMobile: boolean;
  readonly run: TableRun;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const cls = itemClass(isMobile);
  return (
    <>
      <button className={cls} onClick={() => run(() => moveActiveTableRow(editor, "up"))} role="menuitem" type="button">
        <ArrowUpIcon className={ICON_CLASS} />
        <span>{t("editor.tableMoveRowUp")}</span>
      </button>
      <button className={cls} onClick={() => run(() => moveActiveTableRow(editor, "down"))} role="menuitem" type="button">
        <ArrowDownIcon className={ICON_CLASS} />
        <span>{t("editor.tableMoveRowDown")}</span>
      </button>
      <button className={cls} onClick={() => run(() => moveActiveTableColumn(editor, "left"))} role="menuitem" type="button">
        <ArrowLeftIcon className={ICON_CLASS} />
        <span>{t("editor.tableMoveColLeft")}</span>
      </button>
      <button className={cls} onClick={() => run(() => moveActiveTableColumn(editor, "right"))} role="menuitem" type="button">
        <ArrowRightIcon className={ICON_CLASS} />
        <span>{t("editor.tableMoveColRight")}</span>
      </button>
    </>
  );
}

function EditorTableFormatSubItems({
  editor,
  isMobile,
  run,
}: {
  readonly editor: Editor;
  readonly isMobile: boolean;
  readonly run: TableRun;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const cls = itemClass(isMobile);
  return (
    <>
      <button className={cls} onClick={() => run(() => alignActiveTableColumn(editor, "left"))} role="menuitem" type="button">
        <AlignLeftIcon className={ICON_CLASS} />
        <span>{t("editor.tableAlignLeft")}</span>
      </button>
      <button className={cls} onClick={() => run(() => alignActiveTableColumn(editor, "center"))} role="menuitem" type="button">
        <AlignCenterIcon className={ICON_CLASS} />
        <span>{t("editor.tableAlignCenter")}</span>
      </button>
      <button className={cls} onClick={() => run(() => alignActiveTableColumn(editor, "right"))} role="menuitem" type="button">
        <AlignRightIcon className={ICON_CLASS} />
        <span>{t("editor.tableAlignRight")}</span>
      </button>
      <Separator className="my-1" />
      <button className={cls} onClick={() => run(() => editor.chain().focus().toggleHeaderRow().run())} role="menuitem" type="button">
        <CheckSquareIcon className={ICON_CLASS} />
        <span>{t("editor.tableToggleHeader")}</span>
      </button>
      <Separator className="my-1" />
      <button className={cls} onClick={() => run(() => sortTableByActiveColumn(editor, "asc"))} role="menuitem" type="button">
        <SortAscIcon className={ICON_CLASS} />
        <span>{t("editor.tableSortAsc")}</span>
      </button>
      <button className={cls} onClick={() => run(() => sortTableByActiveColumn(editor, "desc"))} role="menuitem" type="button">
        <SortDescIcon className={ICON_CLASS} />
        <span>{t("editor.tableSortDesc")}</span>
      </button>
    </>
  );
}

function EditorTableCopySubItems({
  editor,
  isMobile,
  run,
}: {
  readonly editor: Editor;
  readonly isMobile: boolean;
  readonly run: TableRun;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const cls = itemClass(isMobile);
  const copyTable = (format: "markdown" | "csv"): void => {
    const matrix = extractActiveTableMatrix(editor);
    if (matrix.length === 0) return;
    const text = format === "markdown" ? formatMatrixAsGfmMarkdown(matrix) : formatMatrixAsCsv(matrix);
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clipboard?.writeText) {
      inkadeNotifier.error(t("controlUi.copyFailed"));
      return;
    }
    void clipboard
      .writeText(text)
      .then(() => inkadeNotifier.success(t("common.copied")))
      .catch((err: unknown) => inkadeNotifier.error(t("controlUi.copyFailed"), err));
  };
  return (
    <>
      <button className={cls} onClick={() => run(() => copyTable("markdown"))} role="menuitem" type="button">
        <CopyIcon className={ICON_CLASS} />
        <span>{t("editor.tableCopyMarkdown")}</span>
      </button>
      <button className={cls} onClick={() => run(() => copyTable("csv"))} role="menuitem" type="button">
        <FileSpreadsheetIcon className={ICON_CLASS} />
        <span>{t("editor.tableCopyCsv")}</span>
      </button>
    </>
  );
}

interface TableSubmenuRowProps {
  readonly id: Exclude<TableSubmenuId, null>;
  readonly itemCount: number;
  readonly label: string;
  readonly icon: React.ReactNode;
  readonly openSubmenu: TableSubmenuId;
  readonly isMobile: boolean;
  readonly onHoverOpen: (id: Exclude<TableSubmenuId, null>) => void;
  readonly onScheduleClose: () => void;
  readonly onCancelClose: () => void;
  readonly onToggleSubmenu: (id: Exclude<TableSubmenuId, null>) => void;
  readonly onCloseSubmenu: () => void;
  readonly children: React.ReactNode;
}

function TableSubmenuRow({
  id,
  itemCount,
  label,
  icon,
  openSubmenu,
  isMobile,
  onHoverOpen,
  onScheduleClose,
  onCancelClose,
  onToggleSubmenu,
  onCloseSubmenu,
  children,
}: TableSubmenuRowProps): React.ReactElement {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusRef = useRef(false);
  const [placement, setPlacement] = useState<SubmenuPlacement>({ left: 0, top: 0 });
  const isOpen = openSubmenu === id;

  const updatePlacement = useCallback((): void => {
    if (isMobile || !triggerRef.current || typeof window === "undefined") return;
    setPlacement(
      resolveTableSubmenuPlacement(
        triggerRef.current.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
        itemCount,
      ),
    );
  }, [isMobile, itemCount]);

  useEffect(() => {
    if (!isOpen) return;
    if (!isMobile) updatePlacement();
    if (pendingFocusRef.current) {
      pendingFocusRef.current = false;
      const firstItem = submenuRef.current?.querySelector<HTMLElement>(
        '[role="menuitem"]:not([disabled])',
      );
      firstItem?.focus();
    }
  }, [isMobile, isOpen, updatePlacement]);

  const handleSubmenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "ArrowLeft" || event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCloseSubmenu();
      triggerRef.current?.focus();
      return;
    }
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    const items = submenuRef.current
      ? Array.from(submenuRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'))
      : [];
    if (items.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const currentIdx =
      event.target instanceof HTMLElement ? items.indexOf(event.target) : -1;
    let nextIdx = 0;
    if (event.key === "ArrowDown") nextIdx = (currentIdx + 1) % items.length;
    else if (event.key === "ArrowUp") nextIdx = (currentIdx - 1 + items.length) % items.length;
    else if (event.key === "End") nextIdx = items.length - 1;
    items[nextIdx]?.focus();
  };

  return (
    <div>
      <button
        aria-expanded={isOpen}
        aria-haspopup="menu"
        className={cn(itemClass(isMobile), isOpen && "bg-accent")}
        data-testid={`table-submenu-${id}`}
        onClick={() => {
          updatePlacement();
          onToggleSubmenu(id);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") {
            event.preventDefault();
            event.stopPropagation();
            onCancelClose();
            updatePlacement();
            if (isOpen) {
              const firstItem = submenuRef.current?.querySelector<HTMLElement>(
                '[role="menuitem"]:not([disabled])',
              );
              firstItem?.focus();
            } else {
              pendingFocusRef.current = true;
              onHoverOpen(id);
            }
          }
        }}
        onMouseEnter={() => {
          if (isMobile) return;
          onCancelClose();
          updatePlacement();
          onHoverOpen(id);
        }}
        onMouseLeave={() => {
          if (!isMobile) onScheduleClose();
        }}
        ref={triggerRef}
        role="menuitem"
        type="button"
      >
        {icon}
        <span className="flex-1 truncate">{label}</span>
        <ChevronRightIcon
          className={cn(
            "ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform duration-[var(--duration-fast)]",
            isMobile && isOpen && "rotate-90",
          )}
        />
      </button>

      {isOpen && isMobile ? (
        <div
          className="my-0.5 ml-3 flex flex-col gap-0.5 border-l border-border/60 pl-2"
          data-slot="editor-context-menu-submenu"
          onKeyDown={handleSubmenuKeyDown}
          ref={submenuRef}
          role="menu"
        >
          {children}
        </div>
      ) : null}

      {isOpen && !isMobile ? (
        <EditorPortal anchor={triggerRef}>
          <EditorPopoverSurface
            className="fixed z-[calc(var(--z-popup)+1)] max-h-[calc(100dvh-2rem)] w-44 overflow-y-auto"
            data-slot="editor-context-menu-submenu"
            density="menu"
            onKeyDown={handleSubmenuKeyDown}
            onMouseEnter={onCancelClose}
            onMouseLeave={onScheduleClose}
            role="menu"
            style={{ left: `${placement.left}px`, top: `${placement.top}px` }}
            surfaceRef={submenuRef}
          >
            {children}
          </EditorPopoverSurface>
        </EditorPortal>
      ) : null}
    </div>
  );
}

/**
 * Linear-density table command surface (`<= 10` Level-1 items):
 * 4 insert actions, 3 submenu triggers (`Move`, `Format & sort`, `Copy`), compact column stats,
 * and 3 immediate danger actions (`Delete row / column / table`).
 */
export function EditorTableContextItems({
  editor,
  isMobile = false,
  onClose,
}: {
  readonly editor: Editor;
  readonly isMobile?: boolean | undefined;
  readonly onClose: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [openSubmenu, setOpenSubmenu] = useState<TableSubmenuId>(null);
  const closeTimerRef = useRef<number | null>(null);

  const cancelClose = useCallback((): void => {
    if (closeTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback((): void => {
    cancelClose();
    if (typeof window === "undefined") return;
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpenSubmenu(null);
    }, SUBMENU_CLOSE_DELAY_MS);
  }, [cancelClose]);

  useEffect(() => cancelClose, [cancelClose]);

  const closeImmediately = useCallback((): void => {
    cancelClose();
    setOpenSubmenu(null);
  }, [cancelClose]);

  const toggleSubmenu = useCallback(
    (id: Exclude<TableSubmenuId, null>): void => {
      cancelClose();
      setOpenSubmenu((prev) => (prev === id ? null : id));
    },
    [cancelClose],
  );

  const run: TableRun = (action) => {
    action();
    onClose();
  };
  const stats = computeActiveTableColumnStats(editor);
  const primaryCls = itemClass(isMobile);
  const dangerCls = itemClass(isMobile, "danger");

  return (
    <>
      <button className={primaryCls} onClick={() => run(() => editor.chain().focus().addRowBefore().run())} onMouseEnter={closeImmediately} role="menuitem" type="button">
        <ArrowUpToLineIcon className={ICON_CLASS} />
        <span>{t("editor.tableAddRowBefore")}</span>
      </button>
      <button className={primaryCls} onClick={() => run(() => editor.chain().focus().addRowAfter().run())} onMouseEnter={closeImmediately} role="menuitem" type="button">
        <ArrowDownToLineIcon className={ICON_CLASS} />
        <span>{t("editor.tableAddRowAfter")}</span>
      </button>
      <button className={primaryCls} onClick={() => run(() => editor.chain().focus().addColumnBefore().run())} onMouseEnter={closeImmediately} role="menuitem" type="button">
        <ArrowLeftToLineIcon className={ICON_CLASS} />
        <span>{t("editor.tableAddColBefore")}</span>
      </button>
      <button className={primaryCls} onClick={() => run(() => editor.chain().focus().addColumnAfter().run())} onMouseEnter={closeImmediately} role="menuitem" type="button">
        <ArrowRightToLineIcon className={ICON_CLASS} />
        <span>{t("editor.tableAddColAfter")}</span>
      </button>

      <Separator className="my-1" />

      <TableSubmenuRow
        icon={<MoveIcon className={ICON_CLASS} />}
        id="move"
        isMobile={isMobile}
        itemCount={4}
        label={t("editor.tableGroupMove")}
        onCancelClose={cancelClose}
        onCloseSubmenu={closeImmediately}
        onHoverOpen={setOpenSubmenu}
        onScheduleClose={scheduleClose}
        onToggleSubmenu={toggleSubmenu}
        openSubmenu={openSubmenu}
      >
        <EditorTableMoveSubItems editor={editor} isMobile={isMobile} run={run} />
      </TableSubmenuRow>

      <TableSubmenuRow
        icon={<SlidersHorizontalIcon className={ICON_CLASS} />}
        id="format"
        isMobile={isMobile}
        itemCount={6}
        label={t("editor.tableGroupFormat")}
        onCancelClose={cancelClose}
        onCloseSubmenu={closeImmediately}
        onHoverOpen={setOpenSubmenu}
        onScheduleClose={scheduleClose}
        onToggleSubmenu={toggleSubmenu}
        openSubmenu={openSubmenu}
      >
        <EditorTableFormatSubItems editor={editor} isMobile={isMobile} run={run} />
      </TableSubmenuRow>

      <TableSubmenuRow
        icon={<CopyIcon className={ICON_CLASS} />}
        id="copy"
        isMobile={isMobile}
        itemCount={2}
        label={t("editor.tableGroupCopy")}
        onCancelClose={cancelClose}
        onCloseSubmenu={closeImmediately}
        onHoverOpen={setOpenSubmenu}
        onScheduleClose={scheduleClose}
        onToggleSubmenu={toggleSubmenu}
        openSubmenu={openSubmenu}
      >
        <EditorTableCopySubItems editor={editor} isMobile={isMobile} run={run} />
      </TableSubmenuRow>

      {stats ? (
        <div
          className="mx-1 mt-1 flex items-center gap-1.5 rounded-[var(--radius-menu-item)] bg-muted/40 px-2 py-1 text-[11px] tabular-nums text-muted-foreground"
          data-testid="table-column-stats"
          onMouseEnter={closeImmediately}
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

      <Separator className="my-1" />

      <button className={dangerCls} onClick={() => run(() => editor.chain().focus().deleteRow().run())} onMouseEnter={closeImmediately} role="menuitem" type="button">
        <TrashIcon className="size-3.5 shrink-0" />
        <span>{t("editor.tableDeleteRow")}</span>
      </button>
      <button className={dangerCls} onClick={() => run(() => editor.chain().focus().deleteColumn().run())} onMouseEnter={closeImmediately} role="menuitem" type="button">
        <TrashIcon className="size-3.5 shrink-0" />
        <span>{t("editor.tableDeleteCol")}</span>
      </button>
      <button className={dangerCls} onClick={() => run(() => editor.chain().focus().deleteTable().run())} onMouseEnter={closeImmediately} role="menuitem" type="button">
        <TrashIcon className="size-3.5 shrink-0" />
        <span>{t("editor.tableDelete")}</span>
      </button>
    </>
  );
}
