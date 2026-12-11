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

function TasksLoadingSkeleton(): React.ReactElement {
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

function TasksErrorState({ state }: { readonly state: TasksWorkspaceState }): React.ReactElement {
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
          <EmptyTitle>{state.t("document.loadFailedTitle")}</EmptyTitle>
          <EmptyDescription>{state.t("document.loadFailedDesc")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={() => void state.tasksQuery.refetch()} size="sm" variant="outline">
            {state.t("common.retry")}
          </Button>
        </EmptyContent>
      </Empty>
    </div>
  );
}

function TasksPaginationFooter({
  state,
  className,
}: {
  readonly state: TasksWorkspaceState;
  readonly className: string;
}): React.ReactElement | null {
  if (!state.hasMoreTasks) return null;
  return (
    <WorkspacePaginationFooter
      className={className}
      hasMore
      isFetchingNextPage={state.tasksQuery.isFetchingNextPage}
      loadMoreLabel={state.t("tasks.loadMore")}
      loadingMoreLabel={state.t("tasks.loadingMore")}
      onLoadMore={() => void state.tasksQuery.fetchNextPage()}
      summaryText={state.t("tasks.loadedOfTotal", { loaded: state.allTasksCount, total: state.totalTasksCount })}
      testId="tasks-pagination-footer"
    />
  );
}

function TasksBoardContentSection({
  state,
  schedulePendingNodeId,
}: {
  readonly state: TasksWorkspaceState;
  readonly schedulePendingNodeId: OutlineNodeId | null | undefined;
}): React.ReactElement {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <TasksBoardView
        activeTagFilter={state.tagFilter || undefined}
        groupBy={state.boardGroupBy}
        onClickTag={(tag) => state.setTagFilter((prev) => (prev === tag ? "" : tag))}
        onConvertToDoc={state.handleConvertTaskToDoc}
        onDeleteTask={state.handleDeleteTask}
        onDispatchAde={(item) =>
          dispatchOrOpenThreadDialog(
            {
              documentId: item.document.id,
              documentTitle: item.document.title,
              nodeId: item.node.id,
              excerpt: item.node.contentText || item.node.contentMarkdown,
            },
            state.setDispatchTarget,
          )
        }
        onGroupByChange={state.setBoardGroupBy}
        onJumpToContext={state.handleJumpToContext}
        onMarkBindingRead={(b) => state.markBindingReadMutation.mutate(b.id)}
        onOpenBinding={(b) => openBindingInHostOrTab(b)}
        onOpenDetail={(item) => state.setDetailNodeId(item.node.id)}
        onPriorityPickerOpenChange={(nodeId, open) => {
          if (open) {
            state.setSelectedNodeId(nodeId);
            state.setPriorityPickerNodeId(nodeId);
          } else if (state.priorityPickerNodeId === nodeId) {
            state.setPriorityPickerNodeId(null);
          }
        }}
        onQuickAddToColumn={
          state.isReadOnly ? undefined : (opts) => state.quickAddMutation.mutate({ ...opts })
        }
        onSchedulePopoverOpenChange={(nodeId, open) => {
          if (open) {
            state.setSelectedNodeId(nodeId);
            state.setWhenOpenNodeId(nodeId);
          } else if (state.whenOpenNodeId === nodeId) {
            state.setWhenOpenNodeId(null);
          }
        }}
        onSelectTask={(nodeId) => state.setSelectedNodeId(nodeId)}
        onToggleComplete={(item, nextChecked) =>
          state.toggleTodoMutation.mutate({ node: item.node, item, nextChecked })
        }
        onToggleSubtask={(subtaskId, nextChecked) =>
          state.toggleSubtaskMutation.mutate({ subtaskId, nextChecked })
        }
        onUpdateSchedule={(item, patch) =>
          state.updateScheduleMutation.mutateAsync({ item, patch }).then(() => undefined)
        }
        priorityPickerNodeId={state.priorityPickerNodeId}
        readonly={state.isReadOnly}
        rowRefs={state.rowRefs}
        schedulePendingNodeId={schedulePendingNodeId}
        schedulePopoverNodeId={state.whenOpenNodeId}
        selectedNodeId={state.selectedNodeId}
        spacesById={state.spaceById}
        tasks={state.filteredTasks}
        todayDate={state.todayStr}
      />
      <TasksPaginationFooter className="shrink-0 py-2" state={state} />
    </div>
  );
}

export function TasksWorkspaceContent({
  state,
  scrollToNodeIdRef,
}: {
  readonly state: TasksWorkspaceState;
  readonly scrollToNodeIdRef: React.MutableRefObject<((nodeId: OutlineNodeId) => void) | null>;
}): React.ReactElement {
  if (state.isTasksPending) return <TasksLoadingSkeleton />;
  if (state.tasksQuery.isError && state.allTasksCount === 0) return <TasksErrorState state={state} />;

  const schedulePendingNodeId = state.updateScheduleMutation.isPending
    ? state.updateScheduleMutation.variables?.item.node.id
    : null;

  if (state.viewMode === "board") {
    return <TasksBoardContentSection schedulePendingNodeId={schedulePendingNodeId} state={state} />;
  }

  if (state.viewMode === "agenda") {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-3 lg:overflow-hidden">
        <TasksAgendaView
          onJumpToContext={state.handleJumpToContext}
          onOpenDetail={(item) => state.setDetailNodeId(item.node.id)}
          onQuickAddToSlot={state.isReadOnly ? undefined : (opts) => state.quickAddMutation.mutate({ ...opts })}
          onToggleComplete={(item, nextChecked) =>
            state.toggleTodoMutation.mutate({ node: item.node, item, nextChecked })
          }
          onUpdateSchedule={(item, patch) =>
            state.updateScheduleMutation.mutateAsync({ item, patch }).then(() => undefined)
          }
          readonly={state.isReadOnly}
          schedulePendingNodeId={schedulePendingNodeId}
          spacesById={state.spaceById}
          tasks={state.filteredTasks}
          todayDate={state.todayStr}
        />
      </div>
    );
  }

  if (state.filteredTasks.length === 0) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        <Empty className="rounded-xl border border-dashed py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CheckSquareIcon />
            </EmptyMedia>
            <EmptyTitle>{state.t("tasks.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{state.t("tasks.emptyDesc")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div className={cn("min-h-0 flex-1 overflow-y-auto pb-6", state.selectedBatchIds.size > 0 && "pb-20")}>
      <TasksVirtualList scrollToNodeIdRef={scrollToNodeIdRef} state={state} />
      <TasksPaginationFooter className="mt-3 pt-3" state={state} />
    </div>
  );
}
