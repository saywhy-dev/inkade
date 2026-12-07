import type { OutlineNodeId } from "@inkade/core";
import {
  Button,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Skeleton,
} from "@inkade/ui";
import { AlertTriangleIcon, CheckSquareIcon } from "@inkade/ui/icons";
import type React from "react";
import { WorkspacePaginationFooter } from "../../shared/WorkspacePaginationFooter.tsx";
import { dispatchOrOpenThreadDialog, openBindingInHostOrTab } from "../../shell/embed-host-bridge.ts";
import { TasksAgendaView } from "../TasksAgendaView.tsx";
import { TasksBoardView } from "../TasksBoardView.tsx";
import { TasksVirtualList } from "../TasksVirtualList.tsx";
import type { TasksWorkspaceState } from "../useTasksWorkspace.ts";

export function TasksWorkspaceContent({
  state,
  scrollToNodeIdRef,
}: {
  readonly state: TasksWorkspaceState;
  readonly scrollToNodeIdRef: React.MutableRefObject<((nodeId: OutlineNodeId) => void) | null>;
}): React.ReactElement {
  const {
    t,
    isReadOnly,
    todayStr,
    viewMode,
    boardGroupBy,
    setBoardGroupBy,
    tagFilter,
    setTagFilter,
    setDispatchTarget,
    selectedBatchIds,
    setDetailNodeId,
    tasksQuery,
    isTasksPending,
    allTasksCount,
    totalTasksCount,
    hasMoreTasks,
    spaceById,
    filteredTasks,
    handleJumpToContext,
    toggleTodoMutation,
    toggleSubtaskMutation,
    quickAddMutation,
    updateScheduleMutation,
    markBindingReadMutation,
  } = state;

  const renderPaginationFooter = (className: string) =>
    hasMoreTasks ? (
      <WorkspacePaginationFooter
        className={className}
        hasMore
        isFetchingNextPage={tasksQuery.isFetchingNextPage}
        loadMoreLabel={t("tasks.loadMore")}
        loadingMoreLabel={t("tasks.loadingMore")}
        onLoadMore={() => void tasksQuery.fetchNextPage()}
        summaryText={t("tasks.loadedOfTotal", { loaded: allTasksCount, total: totalTasksCount })}
        testId="tasks-pagination-footer"
      />
    ) : null;

  if (isTasksPending) {
    return (
      <div aria-busy="true" className="min-h-0 flex-1 overflow-y-auto pb-4">
        <div className="flex flex-col gap-2.5">
          {["w-3/4", "w-2/3", "w-4/5", "w-3/5"].map((wClass, idx) => (
            <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3.5" key={idx}>
              <div className="flex items-start gap-3">
                <Skeleton className="mt-0.5 size-4 shrink-0 rounded-sm" />
                <div className="min-w-0 flex-1">
                  <Skeleton className={`h-4 max-w-full ${wClass}`} />
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <Skeleton className="h-5 w-20 rounded-md" />
                    <Skeleton className="h-5 w-24 rounded-full" />
                    <Skeleton className="h-4 w-14 rounded-full" />
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (tasksQuery.isError && allTasksCount === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <Empty
          className="w-full max-w-md rounded-xl border border-destructive/30 bg-card py-12"
          data-testid="tasks-error-state"
          role="alert"
        >
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <AlertTriangleIcon className="text-destructive-text" />
            </EmptyMedia>
            <EmptyTitle>{t("document.loadFailedTitle")}</EmptyTitle>
            <EmptyDescription>{t("document.loadFailedDesc")}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => void tasksQuery.refetch()} size="sm" variant="outline">
              {t("common.retry")}
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }

  if (viewMode === "board") {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <TasksBoardView
          activeTagFilter={tagFilter || undefined}
          groupBy={boardGroupBy}
          onClickTag={(tag) => setTagFilter((prev) => (prev === tag ? "" : tag))}
          onDispatchAde={(item) =>
            dispatchOrOpenThreadDialog(
              {
                documentId: item.document.id,
                documentTitle: item.document.title,
                nodeId: item.node.id,
                excerpt: item.node.contentText || item.node.contentMarkdown,
              },
              setDispatchTarget,
            )
          }
          onGroupByChange={setBoardGroupBy}
          onJumpToContext={handleJumpToContext}
          onMarkBindingRead={(b) => markBindingReadMutation.mutate(b.id)}
          onOpenBinding={(b) => openBindingInHostOrTab(b)}
          onOpenDetail={(item) => setDetailNodeId(item.node.id)}
          onQuickAddToColumn={isReadOnly ? undefined : (opts) => quickAddMutation.mutate({ ...opts })}
          onToggleComplete={(item, nextChecked) => toggleTodoMutation.mutate({ node: item.node, nextChecked })}
          onToggleSubtask={(subtaskId, nextChecked) => toggleSubtaskMutation.mutate({ subtaskId, nextChecked })}
          onUpdateSchedule={(item, patch) => updateScheduleMutation.mutate({ item, patch })}
          readonly={isReadOnly}
          schedulePendingNodeId={updateScheduleMutation.isPending ? updateScheduleMutation.variables?.item.node.id : null}
          spacesById={spaceById}
          tasks={filteredTasks}
          todayDate={todayStr}
        />
        {renderPaginationFooter("shrink-0 py-2")}
      </div>
    );
  }

  if (viewMode === "agenda") {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-3 lg:overflow-hidden">
        <TasksAgendaView
          onJumpToContext={handleJumpToContext}
          onOpenDetail={(item) => setDetailNodeId(item.node.id)}
          onQuickAddToSlot={isReadOnly ? undefined : (opts) => quickAddMutation.mutate({ ...opts })}
          onToggleComplete={(item, nextChecked) => toggleTodoMutation.mutate({ node: item.node, nextChecked })}
          onUpdateSchedule={(item, patch) => updateScheduleMutation.mutate({ item, patch })}
          readonly={isReadOnly}
          schedulePendingNodeId={updateScheduleMutation.isPending ? updateScheduleMutation.variables?.item.node.id : null}
          spacesById={spaceById}
          tasks={filteredTasks}
          todayDate={todayStr}
        />
      </div>
    );
  }

  if (filteredTasks.length === 0) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        <Empty className="rounded-xl border border-dashed py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CheckSquareIcon />
            </EmptyMedia>
            <EmptyTitle>{t("tasks.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("tasks.emptyDesc")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div className={cn("min-h-0 flex-1 overflow-y-auto pb-6", selectedBatchIds.size > 0 && "pb-20")}>
      <TasksVirtualList scrollToNodeIdRef={scrollToNodeIdRef} state={state} />
      {renderPaginationFooter("mt-3 pt-3")}
    </div>
  );
}
