import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Checkbox } from "@inkade/ui";
import { LockIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { ViewDisplayPopover } from "../../features/shell/ViewDisplayPopover.tsx";
import { ViewHeaderBar } from "../../features/shell/ViewHeaderBar.tsx";
import { useUserPreferences } from "../../features/shell/preferences-store.ts";

export function TrashBulkActionsBar({
  allSelected,
  canHardDelete,
  hardDeleteReady,
  hasNextPage,
  isReadOnly,
  loadedCount,
  onRequestBulkHardDelete,
  onBulkRestore,
  onToggleAll,
  bulkDeletePending,
  bulkRestorePending,
  selectedCount,
  totalTrashedCount,
}: {
  readonly allSelected: boolean;
  readonly canHardDelete: boolean;
  readonly hardDeleteReady: boolean;
  readonly hasNextPage: boolean;
  readonly isReadOnly: boolean;
  readonly loadedCount: number;
  readonly onRequestBulkHardDelete: () => void;
  readonly onBulkRestore: () => void;
  readonly onToggleAll: () => void;
  readonly bulkDeletePending: boolean;
  readonly bulkRestorePending: boolean;
  readonly selectedCount: number;
  readonly totalTrashedCount: number;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const selectAllLabel = hasNextPage
    ? t("trash.selectAllLoaded", { count: loadedCount })
    : t("trash.selectAll");
  const remainingCount = Math.max(0, totalTrashedCount - loadedCount);

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Checkbox
            aria-label={selectAllLabel}
            checked={allSelected}
            disabled={isReadOnly}
            onCheckedChange={onToggleAll}
          />
          <span className="text-xs text-muted-foreground">
            {t("trash.selectedCount", { count: selectedCount })}
          </span>
        </div>
        {!isReadOnly && selectedCount > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              loading={bulkRestorePending}
              onClick={onBulkRestore}
              size="xs"
              type="button"
              variant="default"
            >
              <span>{t("trash.restoreSelected")}</span>
            </Button>
            {canHardDelete ? (
              <Button
                disabled={bulkDeletePending || !hardDeleteReady}
                onClick={onRequestBulkHardDelete}
                size="xs"
                type="button"
                variant="destructive-outline"
              >
                <TrashIcon className="size-3.5" />
                <span>{t("trash.hardDeleteSelected")}</span>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {hasNextPage && selectedCount > 0 ? (
        <p className="text-[11px] text-muted-foreground" data-testid="trash-loaded-only-hint">
          {t("trash.loadedOnlyHint", { loaded: loadedCount, remaining: remainingCount })}
        </p>
      ) : (
        <p className="text-[11px] text-muted-foreground">{t("trash.restorePrimaryHint")}</p>
      )}
    </div>
  );
}


export function TrashHeaderBar({
  canHardDelete,
  hardDeleteReady,
  canvasWidth,
  totalTrashedCount,
  emptyPending,
  isReadOnly,
  onChangeCanvasWidth,
  onRequestEmptyTrash,
}: {
  readonly canHardDelete: boolean;
  readonly hardDeleteReady: boolean;
  readonly canvasWidth: ReturnType<typeof useUserPreferences>["preferences"]["layout"]["workspaceCanvasWidth"];
  readonly totalTrashedCount: number;
  readonly emptyPending: boolean;
  readonly isReadOnly: boolean;
  readonly onChangeCanvasWidth: (
    next: ReturnType<typeof useUserPreferences>["preferences"]["layout"]["workspaceCanvasWidth"],
  ) => void;
  readonly onRequestEmptyTrash: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <ViewHeaderBar
      actions={
        <div className="flex items-center gap-1.5">
          {!canHardDelete && (
            <Badge size="sm" variant="outline">
              <LockIcon className="size-3" />
              <span>{t("agentControl.hardDeleteBlockedPolicy")}</span>
            </Badge>
          )}
          {canHardDelete && !isReadOnly && totalTrashedCount > 0 ? (
            <Button
              disabled={emptyPending || !hardDeleteReady}
              loading={emptyPending}
              onClick={onRequestEmptyTrash}
              size="xs"
              type="button"
              variant="destructive-outline"
            >
              <TrashIcon className="size-3.5" />
              <span>{t("trash.emptyTrash")}</span>
            </Button>
          ) : null}
          <ViewDisplayPopover
            compact
            widthControl={{ kind: "canvas", value: canvasWidth, onChange: onChangeCanvasWidth }}
          />
        </div>
      }
      testId="trash-header"
      title={
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
            {t("trash.title")}
          </h1>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
            {totalTrashedCount}
          </span>
        </div>
      }
    />
  );
}

