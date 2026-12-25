import type { Space, SpaceId, TaskId, TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  ConfirmActionDialog,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Skeleton,
} from "@inkade/ui";
import { RotateCcwIcon, TrashIcon, WifiOffIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { formatIsoFullTimestamp } from "../../features/shared/formatters.ts";
import { ViewLoadErrorCard } from "../../features/shell/ViewLoadErrorCard.tsx";

export interface TrashTasksListProps {
  readonly trashedTasks: readonly TaskRecord[];
  readonly totalTrashedCount: number;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly isOffline: boolean;
  readonly isReadOnly: boolean;
  readonly canHardDelete: boolean;
  readonly hardDeleteReady: boolean;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly restoringId: TaskId | null;
  readonly deletingId: TaskId | null;
  readonly onRetry: () => void;
  readonly onFetchNextPage: () => void;
  readonly onRestore: (taskId: TaskId) => void;
  readonly onHardDelete: (taskId: TaskId) => Promise<unknown>;
}

export function TrashTasksList({
  trashedTasks,
  totalTrashedCount,
  spaceById,
  isPending,
  isError,
  isOffline,
  isReadOnly,
  canHardDelete,
  hardDeleteReady,
  hasNextPage,
  isFetchingNextPage,
  restoringId,
  deletingId,
  onRetry,
  onFetchNextPage,
  onRestore,
  onHardDelete,
}: TrashTasksListProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [confirmTarget, setConfirmTarget] = useState<TaskRecord | null>(null);

  if (isPending) {
    return (
      <div
        aria-busy="true"
        className="divide-y divide-border/60 rounded-xl border border-border/60 bg-card"
        data-testid="trash-tasks-loading"
      >
        {[0, 1, 2].map((idx) => (
          <div className="flex items-center justify-between gap-3 px-4 py-3" key={idx}>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-48 max-w-full" />
              <Skeleton className="h-3 w-32 max-w-full" />
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Skeleton className="h-7 w-16 rounded-md" />
              <Skeleton className="h-7 w-16 rounded-md" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <ViewLoadErrorCard
        description={t("trash.loadFailedDesc")}
        onRetry={onRetry}
        title={t("trash.tasksLoadFailedTitle")}
      />
    );
  }

  if (trashedTasks.length === 0) {
    return (
      <Empty className="py-16" data-testid={isOffline ? "trash-tasks-offline-empty" : "trash-tasks-empty"}>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            {isOffline ? <WifiOffIcon /> : <TrashIcon />}
          </EmptyMedia>
          <EmptyTitle>{isOffline ? t("trash.offlineEmptyTitle") : t("trash.tasksEmptyTitle")}</EmptyTitle>
          <EmptyDescription>
            {isOffline ? t("trash.offlineEmptyDesc") : t("trash.tasksEmptyDesc")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="flex flex-col gap-2" data-testid="trash-tasks-list">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span className="tabular-nums">
          {t("trash.tasksLoadedCounter", {
            loaded: trashedTasks.length,
            total: totalTrashedCount,
          })}
        </span>
      </div>
      <div className="divide-y divide-border/60 rounded-xl border border-border/60 bg-card">
        {trashedTasks.map((task) => {
          const spaceName = spaceById.get(task.spaceId)?.name ?? t("trash.noSpaceLabel");
          const trashedLabel = task.trashedAt ? formatIsoFullTimestamp(task.trashedAt) : "";
          const rowBusy = restoringId === task.id || deletingId === task.id;
          return (
            <div
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              data-testid={`trash-task-row-${task.id}`}
              key={task.id}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  {task.taskKey ? (
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                      {task.taskKey}
                    </span>
                  ) : null}
                  <span className="truncate text-sm font-medium text-foreground">{task.title}</span>
                </div>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                  {spaceName}
                  {trashedLabel ? ` · ${t("trash.trashedAt", { time: trashedLabel })}` : ""}
                </p>
              </div>
              {!isReadOnly ? (
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    data-testid={`trash-task-restore-${task.id}`}
                    disabled={rowBusy}
                    loading={restoringId === task.id}
                    onClick={() => onRestore(task.id)}
                    size="xs"
                    type="button"
                    variant="default"
                  >
                    <RotateCcwIcon className="size-3.5" />
                    <span>{t("trash.taskRestore")}</span>
                  </Button>
                  {canHardDelete ? (
                    <Button
                      data-testid={`trash-task-hard-delete-${task.id}`}
                      disabled={rowBusy || !hardDeleteReady}
                      loading={deletingId === task.id}
                      onClick={() => setConfirmTarget(task)}
                      size="xs"
                      type="button"
                      variant="destructive-outline"
                    >
                      <TrashIcon className="size-3.5" />
                      <span>{t("trash.taskHardDelete")}</span>
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {hasNextPage ? (
        <div className="flex justify-center pt-1">
          <Button
            disabled={isFetchingNextPage}
            loading={isFetchingNextPage}
            onClick={onFetchNextPage}
            size="sm"
            type="button"
            variant="outline"
          >
            {isFetchingNextPage ? t("trash.loadingMore") : t("trash.loadMore")}
          </Button>
        </div>
      ) : null}
      <ConfirmActionDialog
        confirmLabel={t("trash.taskHardDelete")}
        description={t("trash.taskHardDeleteConfirmDesc")}
        destructive
        onConfirm={() => {
          if (!confirmTarget) return;
          const targetId = confirmTarget.id;
          void onHardDelete(targetId).then(
            () => setConfirmTarget(null),
            () => undefined,
          );
        }}
        onOpenChange={(open) => {
          if (!open && deletingId === null) setConfirmTarget(null);
        }}
        open={confirmTarget !== null}
        pending={confirmTarget !== null && deletingId === confirmTarget.id}
        testId="trash-task-hard-delete-confirm"
        title={t("trash.taskHardDeleteConfirmTitle", { title: confirmTarget?.title ?? "" })}
      />
    </div>
  );
}
