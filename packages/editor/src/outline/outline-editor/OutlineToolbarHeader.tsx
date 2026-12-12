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

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2 border-b border-border/50",
        showBreadcrumbs ? "justify-between pb-2" : "justify-end pb-1",
      )}
    >
      {showBreadcrumbs ? (
        <nav
          aria-label={t("outline.breadcrumbLabel")}
          className="flex flex-wrap items-center gap-1 text-sm"
        >
          {breadcrumbs.map((crumb, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            return (
              <span className="inline-flex items-center gap-1" key={crumb.id}>
                {idx > 0 && <ChevronRightIcon className="size-3.5 text-muted-foreground" />}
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
      ) : null}

      <div className="flex items-center gap-0.5">
        {!readOnly && (
          <>
            {showHistoryActions ? (
              <>
                <Button
                  aria-label={t("outline.undo")}
                  disabled={!canUndo}
                  onClick={onUndo}
                  size="icon-xs"
                  title={t("outline.undo")}
                  variant="ghost"
                >
                  <UndoIcon />
                </Button>
                <Button
                  aria-label={t("outline.redo")}
                  disabled={!canRedo}
                  onClick={onRedo}
                  size="icon-xs"
                  title={t("outline.redo")}
                  variant="ghost"
                >
                  <RedoIcon />
                </Button>
              </>
            ) : null}
            <span className="inline-flex items-center gap-0.5 md:hidden">
              <Button
                aria-label={t("outline.outdent")}
                onClick={onOutdent}
                size="icon-xs"
                title={t("outline.outdent")}
                variant="ghost"
              >
                <ListIndentDecreaseIcon />
              </Button>
              <Button
                aria-label={t("outline.indent")}
                onClick={onIndent}
                size="icon-xs"
                title={t("outline.indent")}
                variant="ghost"
              >
                <ListIndentIncreaseIcon />
              </Button>
            </span>
          </>
        )}
        {hasBatchCollapse && (
          <>
            <Button
              aria-label={t("outline.expandAll")}
              onClick={onExpandAll}
              size="icon-xs"
              title={t("outline.expandAll")}
              variant="ghost"
            >
              <ChevronsUpDownIcon />
            </Button>
            <Button
              aria-label={t("outline.collapseAll")}
              onClick={onCollapseAll}
              size="icon-xs"
              title={t("outline.collapseAll")}
              variant="ghost"
            >
              <ChevronsDownUpIcon />
            </Button>
          </>
        )}
        {!readOnly && (
          <Button onClick={onAddRootNode} size="xs" variant="outline">
            <PlusIcon />
            {t("outline.newNode")}
          </Button>
        )}
      </div>
    </div>
  );
}
