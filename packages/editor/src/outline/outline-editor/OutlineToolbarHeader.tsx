"use client";

import type { OutlineNodeId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AddIcon } from "@solar-icons/react/linear/add";
import { AltArrowRightIcon } from "@solar-icons/react/linear/alt-arrow-right";
import { ChevronsDownUpIcon } from "@solar-icons/react/linear/chevrons-down-up";
import { ChevronsUpDownIcon } from "@solar-icons/react/linear/chevrons-up-down";
import { ListIndentDecreaseIcon } from "@solar-icons/react/linear/list-indent-decrease";
import { ListIndentIncreaseIcon } from "@solar-icons/react/linear/list-indent-increase";
import { UndoLeftIcon } from "@solar-icons/react/linear/undo-left";
import { UndoRightIcon } from "@solar-icons/react/linear/undo-right";
import type React from "react";
import { Button, cn } from "@inkade/ui";
import type { OutlineBreadcrumbItem } from "../outline-helpers.ts";

export interface OutlineToolbarHeaderProps {
  readonly breadcrumbs: readonly OutlineBreadcrumbItem[];
  readonly hideRootBreadcrumbTitle: boolean;
  readonly readOnly: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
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

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
      <nav
        aria-label={t("outline.breadcrumbLabel")}
        className="flex flex-wrap items-center gap-1 text-sm"
      >
        {hideRootBreadcrumbTitle && breadcrumbs.length <= 1 ? (
          <span className="px-1 text-xs font-medium text-muted-foreground">
            {t("common.kindOutline")}
          </span>
        ) : (
          breadcrumbs.map((crumb, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            return (
              <span className="inline-flex items-center gap-1" key={crumb.id}>
                {idx > 0 && <AltArrowRightIcon className="size-3.5 text-muted-foreground" />}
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
          })
        )}
      </nav>

      <div className="flex items-center gap-1">
        {!readOnly && (
          <>
            <Button
              aria-label={t("outline.undo")}
              disabled={!canUndo}
              onClick={onUndo}
              size="icon-xs"
              title={t("outline.undo")}
              variant="ghost"
            >
              <UndoLeftIcon />
            </Button>
            <Button
              aria-label={t("outline.redo")}
              disabled={!canRedo}
              onClick={onRedo}
              size="icon-xs"
              title={t("outline.redo")}
              variant="ghost"
            >
              <UndoRightIcon />
            </Button>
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
            <AddIcon />
            {t("outline.newNode")}
          </Button>
        )}
      </div>
    </div>
  );
}
