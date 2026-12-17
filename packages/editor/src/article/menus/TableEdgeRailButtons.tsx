"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import { Columns2Icon, MoreHorizontalIcon, Rows3Icon } from "@inkade/ui/icons";
import type React from "react";
import {
  resolveDesktopTableRailLayout,
  resolveMobileTablePillLayout,
  type TableEdgeContainerBounds,
  type TableViewportRect,
  type ViewportSize,
} from "./table-edge-geometry.ts";

const RAIL_CLASS =
  "pointer-events-auto absolute flex items-center justify-center rounded-full border border-border/50 bg-popover/85 text-muted-foreground/75 opacity-35 shadow-[var(--inkade-shadow-overlay)] backdrop-blur-sm transition-[opacity,background-color,color] duration-[var(--duration-fast)] hover:bg-accent hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

const MENU_TRIGGER_CLASS =
  "pointer-events-auto absolute flex size-6 items-center justify-center rounded-[var(--radius-menu-item)] border border-border/50 bg-popover/90 text-muted-foreground/80 opacity-70 shadow-[var(--inkade-shadow-overlay)] backdrop-blur-sm transition-[opacity,background-color,color] duration-[var(--duration-fast)] hover:bg-accent hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

const TOUCH_PILL_BUTTON_CLASS =
  "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 text-[11px] font-medium text-foreground/85 transition-colors active:bg-accent hover:bg-accent";

const DOCK_BUTTON_CLASS =
  "inline-flex h-6 cursor-pointer items-center gap-1 rounded-[var(--radius-menu-item)] px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";

export interface TableEdgeRailButtonsProps {
  readonly rect: TableViewportRect;
  readonly bounds: TableEdgeContainerBounds;
  readonly viewport: ViewportSize;
  readonly isTouchOrNarrow: boolean;
  readonly onAddRow: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onAddColumn: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onOpenMenu: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

/**
 * Responsive table edge affordances:
 * - Touch / `< 768px`: renders one compact `[ + Row ] [ + Column ] [ ⋯ Table ]` pill bar outside
 *   the table top/bottom border, completely clear of header text and the right vertical scrollbar.
 * - Desktop fine pointer: gentle `opacity-35` edge rails outside the table when focused/hovered;
 *   if the table overflows `.tableWrapper` or lacks outer right margin, docks `[ + Col ] [ ⋯ ]`
 *   cleanly above the top-right outer corner instead of overlapping cells.
 */
export function TableEdgeRailButtons({
  rect,
  bounds,
  viewport,
  isTouchOrNarrow,
  onAddRow,
  onAddColumn,
  onOpenMenu,
}: TableEdgeRailButtonsProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (isTouchOrNarrow) {
    const pill = resolveMobileTablePillLayout(bounds, viewport);
    return (
      <div
        className="pointer-events-auto fixed flex h-[30px] w-fit items-center gap-0.5 rounded-full border border-[var(--border-overlay)] bg-popover/95 px-1 shadow-[var(--inkade-shadow-overlay)] backdrop-blur-md"
        data-layout="touch-pill"
        data-placement={pill.placement}
        data-testid="table-touch-pill-bar"
        style={{
          left: `${pill.left}px`,
          top: `${pill.top}px`,
          maxWidth: `${pill.maxWidth}px`,
        }}
      >
        <button
          aria-label={t("editor.tableEdgeAddRowAria")}
          className={TOUCH_PILL_BUTTON_CLASS}
          data-testid="table-edge-add-row"
          onClick={onAddRow}
          onMouseDown={(event) => event.preventDefault()}
          type="button"
        >
          <Rows3Icon className="size-3.5" />
          <span>{t("editor.tableTouchAddRow")}</span>
        </button>
        <button
          aria-label={t("editor.tableEdgeAddColAria")}
          className={TOUCH_PILL_BUTTON_CLASS}
          data-testid="table-edge-add-col"
          onClick={onAddColumn}
          onMouseDown={(event) => event.preventDefault()}
          type="button"
        >
          <Columns2Icon className="size-3.5" />
          <span>{t("editor.tableTouchAddCol")}</span>
        </button>
        <button
          aria-label={t("editor.tableEdgeMenuAria")}
          className={cn(TOUCH_PILL_BUTTON_CLASS, "px-1.5")}
          data-testid="table-edge-menu-trigger"
          onClick={onOpenMenu}
          onMouseDown={(event) => event.preventDefault()}
          title={t("editor.tableEdgeMenuAria")}
          type="button"
        >
          <MoreHorizontalIcon className="size-3.5" />
        </button>
      </div>
    );
  }

  const desktop = resolveDesktopTableRailLayout(rect, bounds, viewport);

  return (
    <>
      {desktop.showBottomRail ? (
        <button
          aria-label={t("editor.tableEdgeAddRowAria")}
          className={cn(RAIL_CLASS, "h-4")}
          data-testid="table-edge-add-row"
          onClick={onAddRow}
          onMouseDown={(event) => event.preventDefault()}
          style={{
            left: `${desktop.bottomRailLeft}px`,
            top: `${desktop.bottomRailTop}px`,
            width: `${desktop.bottomRailWidth}px`,
          }}
          title={t("editor.tableEdgeAddRowAria")}
          type="button"
        >
          <Rows3Icon className="size-3.5" />
        </button>
      ) : null}

      {desktop.showRightRail ? (
        <>
          <button
            aria-label={t("editor.tableEdgeAddColAria")}
            className={cn(RAIL_CLASS, "w-4")}
            data-testid="table-edge-add-col"
            onClick={onAddColumn}
            onMouseDown={(event) => event.preventDefault()}
            style={{
              left: `${desktop.rightRailLeft}px`,
              top: `${desktop.columnTop}px`,
              height: `${desktop.columnHeight}px`,
            }}
            title={t("editor.tableEdgeAddColAria")}
            type="button"
          >
            <Columns2Icon className="size-3.5" />
          </button>

          <button
            aria-label={t("editor.tableEdgeMenuAria")}
            className={MENU_TRIGGER_CLASS}
            data-testid="table-edge-menu-trigger"
            onClick={onOpenMenu}
            onMouseDown={(event) => event.preventDefault()}
            style={{
              left: `${desktop.menuTriggerLeft}px`,
              top: `${desktop.topAnchorY}px`,
            }}
            title={t("editor.tableEdgeMenuAria")}
            type="button"
          >
            <MoreHorizontalIcon className="size-3.5" />
          </button>
        </>
      ) : (
        <div
          className="pointer-events-auto fixed flex items-center gap-0.5 rounded-[var(--radius-menu-item)] border border-[var(--border-overlay)] bg-popover/92 p-0.5 opacity-80 shadow-[var(--inkade-shadow-overlay)] backdrop-blur-sm transition-opacity hover:opacity-100"
          data-layout="top-right-dock"
          data-testid="table-edge-top-dock"
          style={{
            left: `${desktop.topDockRight}px`,
            top: `${desktop.topAnchorY}px`,
            transform: "translateX(-100%)",
          }}
        >
          <button
            aria-label={t("editor.tableEdgeAddColAria")}
            className={DOCK_BUTTON_CLASS}
            data-testid="table-edge-add-col"
            onClick={onAddColumn}
            onMouseDown={(event) => event.preventDefault()}
            title={t("editor.tableEdgeAddColAria")}
            type="button"
          >
            <Columns2Icon className="size-3.5" />
            <span>{t("editor.tableTouchAddCol")}</span>
          </button>
          <button
            aria-label={t("editor.tableEdgeMenuAria")}
            className={cn(DOCK_BUTTON_CLASS, "px-1")}
            data-testid="table-edge-menu-trigger"
            onClick={onOpenMenu}
            onMouseDown={(event) => event.preventDefault()}
            title={t("editor.tableEdgeMenuAria")}
            type="button"
          >
            <MoreHorizontalIcon className="size-3.5" />
          </button>
        </div>
      )}
    </>
  );
}
