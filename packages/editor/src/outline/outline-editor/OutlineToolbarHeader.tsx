"use client";

import type { OutlineBreadcrumbItem, OutlineNodeId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  ListIndentDecreaseIcon,
  ListIndentIncreaseIcon,
  PlusIcon,
  RedoIcon,
  UndoIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { Button, cn } from "@inkade/ui";

export interface OutlineToolbarHeaderProps {
  readonly breadcrumbs: readonly OutlineBreadcrumbItem[];
  readonly hideRootBreadcrumbTitle: boolean;
  readonly readOnly: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** `false` when an embedding host renders the only undo/redo command area. */
  readonly showHistoryActions: boolean;
  readonly hasBatchCollapse: boolean;
  /** Quiet section label used when breadcrumbs are hidden (e.g. Daily's non-zoomed canvas). */
  readonly sectionTitle?: string | undefined;
  /** Forces the calm borderless mode even when breadcrumbs are present. */
  readonly borderless?: boolean | undefined;
  readonly onSelectBreadcrumb: (id: OutlineNodeId | null) => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onOutdent: () => void;
  readonly onIndent: () => void;
  readonly onExpandAll: () => void;
  readonly onCollapseAll: () => void;
  readonly onAddRootNode: () => void;
}

export function OutlineToolbarHeader({
  breadcrumbs,
  hideRootBreadcrumbTitle,
  readOnly,
  canUndo,
  canRedo,
  showHistoryActions,
  hasBatchCollapse,
  sectionTitle,
  borderless = false,
  onSelectBreadcrumb,
  onUndo,
  onRedo,
  onOutdent,
  onIndent,
  onExpandAll,
  onCollapseAll,
  onAddRootNode,
}: OutlineToolbarHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const showBreadcrumbs = !(hideRootBreadcrumbTitle && breadcrumbs.length <= 1);
  const calm = borderless || !showBreadcrumbs;

  return (
    <div
      className={cn(
        "flex items-center gap-2",
        calm
          ? "flex-nowrap justify-between"
          : "flex-wrap justify-between border-b border-border/50 pb-2",
      )}
      data-outline-section-header={calm && sectionTitle ? "true" : undefined}
    >
      {calm ? (
        sectionTitle ? (
          <p className="truncate text-[11px] font-medium text-muted-foreground">{sectionTitle}</p>
        ) : (
          <span aria-hidden="true" />
        )
      ) : (
        <nav
          aria-label={t("outline.breadcrumbLabel")}
          className="flex flex-wrap items-center gap-1 text-sm"
        >
          {breadcrumbs.map((crumb, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            return (
              <span className="inline-flex items-center gap-1" key={crumb.id}>
                {idx > 0 && <ChevronRightIcon className="size-4 text-muted-foreground" />}
                <button
                  className={cn(
                    "cursor-pointer rounded px-1.5 py-0.5 text-left transition-colors hover:bg-muted",
                    isLast ? "font-semibold text-foreground" : "text-muted-foreground",
                  )}
                  onClick={() => onSelectBreadcrumb(crumb.id === "__root__" ? null : crumb.id)}
                  type="button"
                >
                  {crumb.label}
                </button>
              </span>
            );
          })}
        </nav>
      )}

      <div className="flex shrink-0 items-center gap-0.5">
        {!readOnly && (
          <>
            {showHistoryActions ? (
              <>
                <Button
                  aria-label={t("outline.undo")}
                  disabled={!canUndo}
                  onClick={onUndo}
                  size="icon-sm"
                  title={t("outline.undo")}
                  variant="ghost"
                >
                  <UndoIcon className="size-4" />
                </Button>
                <Button
                  aria-label={t("outline.redo")}
                  disabled={!canRedo}
                  onClick={onRedo}
                  size="icon-sm"
                  title={t("outline.redo")}
                  variant="ghost"
                >
                  <RedoIcon className="size-4" />
                </Button>
              </>
            ) : null}
            <span className="inline-flex items-center gap-0.5 md:hidden">
              <Button
                aria-label={t("outline.outdent")}
                onClick={onOutdent}
                size="icon-sm"
                title={t("outline.outdent")}
                variant="ghost"
              >
                <ListIndentDecreaseIcon className="size-4" />
              </Button>
              <Button
                aria-label={t("outline.indent")}
                onClick={onIndent}
                size="icon-sm"
                title={t("outline.indent")}
                variant="ghost"
              >
                <ListIndentIncreaseIcon className="size-4" />
              </Button>
            </span>
          </>
        )}
        {hasBatchCollapse && (
          <>
            <Button
              aria-label={t("outline.expandAll")}
              onClick={onExpandAll}
              size="icon-sm"
              title={t("outline.expandAll")}
              variant="ghost"
            >
              <ChevronsUpDownIcon className="size-4" />
            </Button>
            <Button
              aria-label={t("outline.collapseAll")}
              onClick={onCollapseAll}
              size="icon-sm"
              title={t("outline.collapseAll")}
              variant="ghost"
            >
              <ChevronsDownUpIcon className="size-4" />
            </Button>
          </>
        )}
        {!readOnly && (
          <Button
            aria-label={t("outline.newNode")}
            onClick={onAddRootNode}
            size={calm ? "icon-sm" : "xs"}
            title={t("outline.newNode")}
            variant="outline"
          >
            <PlusIcon className="size-4" />
            {!calm ? <span>{t("outline.newNode")}</span> : null}
          </Button>
        )}
      </div>
    </div>
  );
}
