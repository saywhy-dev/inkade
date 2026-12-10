"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import { MoreHorizontalIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import {
  HANDLE_EDGE_PADDING,
  type TableViewportRect,
  type ViewportSize,
} from "./table-edge-geometry.ts";

const RAIL_CLASS =
  "pointer-events-auto absolute flex items-center justify-center rounded-full border border-border/50 bg-popover/85 text-muted-foreground/70 opacity-0 shadow-[var(--inkade-shadow-overlay)] backdrop-blur-sm transition-[opacity,background-color,color] duration-[var(--duration-fast)] hover:bg-accent hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:opacity-70";

const MENU_TRIGGER_CLASS =
  "pointer-events-auto absolute flex size-6 items-center justify-center rounded-[var(--radius-menu-item)] border border-border/50 bg-popover/85 text-muted-foreground/70 opacity-60 shadow-[var(--inkade-shadow-overlay)] backdrop-blur-sm transition-[opacity,background-color,color] duration-[var(--duration-fast)] hover:bg-accent hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:opacity-90";

export interface TableEdgeRailButtonsProps {
  readonly rect: TableViewportRect;
  readonly viewport: ViewportSize;
  readonly onAddRow: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onAddColumn: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onOpenMenu: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

/**
 * Hairline row/column rails plus the `⋯` trigger. Each rail is clamped into the visual viewport
 * so a table that is partially scrolled off-screen still exposes a reachable affordance.
 */
export function TableEdgeRailButtons({
  rect,
  viewport,
  onAddRow,
  onAddColumn,
  onOpenMenu,
}: TableEdgeRailButtonsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const left = Math.max(rect.left, HANDLE_EDGE_PADDING);
  const right = Math.min(rect.right, viewport.width - HANDLE_EDGE_PADDING);
  const rowTop = rect.bottom + 2;
  const columnTop = Math.max(rect.top, HANDLE_EDGE_PADDING);
  const columnBottom = Math.min(rect.bottom, viewport.height - HANDLE_EDGE_PADDING);

  return (
    <>
      {rowTop + 20 <= viewport.height ? (
        <button
          aria-label={t("editor.tableEdgeAddRowAria")}
          className={cn(RAIL_CLASS, "h-4")}
          data-testid="table-edge-add-row"
          onClick={onAddRow}
          onMouseDown={(event) => event.preventDefault()}
          style={{ left: `${left}px`, top: `${rowTop}px`, width: `${Math.max(48, right - left)}px` }}
          title={t("editor.tableEdgeAddRowAria")}
          type="button"
        >
          <PlusIcon className="size-3" />
        </button>
      ) : null}

      {columnBottom - columnTop >= 24 ? (
        <button
          aria-label={t("editor.tableEdgeAddColAria")}
          className={cn(RAIL_CLASS, "w-4")}
          data-testid="table-edge-add-col"
          onClick={onAddColumn}
          onMouseDown={(event) => event.preventDefault()}
          style={{
            left: `${Math.min(rect.right + 2, viewport.width - HANDLE_EDGE_PADDING - 16)}px`,
            top: `${columnTop}px`,
            height: `${Math.max(24, columnBottom - columnTop)}px`,
          }}
          title={t("editor.tableEdgeAddColAria")}
          type="button"
        >
          <PlusIcon className="size-3" />
        </button>
      ) : null}

      <button
        aria-label={t("editor.tableEdgeMenuAria")}
        className={MENU_TRIGGER_CLASS}
        data-testid="table-edge-menu-trigger"
        onClick={onOpenMenu}
        onMouseDown={(event) => event.preventDefault()}
        style={{
          left: `${Math.min(rect.right, viewport.width - HANDLE_EDGE_PADDING) - 24}px`,
          top: `${Math.max(rect.top - 26, HANDLE_EDGE_PADDING)}px`,
        }}
        title={t("editor.tableEdgeMenuAria")}
        type="button"
      >
        <MoreHorizontalIcon className="size-3.5" />
      </button>
    </>
  );
}
