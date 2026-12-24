import {
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS,
  SAVED_VIEW_TASK_STATUS_FILTERS,
  TASKS_GROUP_FILTERS,
  TASKS_VIEW_MODES,
  type TaskId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import {
  Button,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@inkade/ui";
import { CheckSquareIcon, PlusIcon } from "@inkade/ui/icons";
import { detectPlatform, HotkeysProvider } from "@tanstack/react-hotkeys";
import type React from "react";
import { Suspense } from "react";
import { lazyNamed } from "../../../router/lazy-named.ts";
import { WorkspacePaginationFooter } from "../../shared/WorkspacePaginationFooter.tsx";
import { canResetEmptyKind, resolveEmptyKind } from "../../shell/empty-state-resolver.ts";
import { ViewLoadErrorCard } from "../../shell/ViewLoadErrorCard.tsx";
import {
  TasksAgendaSkeleton,
  TasksBoardSkeleton,
  TasksListSkeleton,
} from "../../shell/ViewSkeletons.tsx";
import { openBindingInHostOrTab } from "../../shell/embed-host-bridge.ts";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";
import { useAgendaTaskDuplicate } from "../hooks/useAgendaTaskDuplicate.ts";
import { TasksBoardView } from "../TasksBoardView.tsx";
import { TasksVirtualList } from "../TasksVirtualList.tsx";
import { resolveAgendaShowCompletedOverride, TASK_RULE_SPACE } from "../tasks-filter-rules.ts";
import type { TasksWorkspaceState } from "../useTasksWorkspace.ts";

const LazyTasksAgendaView = lazyNamed(
  () => import("../TasksAgendaView.tsx"),
  "TasksAgendaView",
);

function TasksLoadingSkeleton({
  viewMode,
}: {
  readonly viewMode: TasksWorkspaceState["viewMode"];
}): React.ReactElement {
  if (viewMode === TASKS_VIEW_MODES.byKey.Board) return <TasksBoardSkeleton />;
  if (viewMode === TASKS_VIEW_MODES.byKey.Agenda) return <TasksAgendaSkeleton />;
  return <TasksListSkeleton />;
}

function TasksErrorState({ state }: { readonly state: TasksWorkspaceState }): React.ReactElement {
  return (
    <ViewLoadErrorCard
      description={state.t("tasks.loadFailedDesc")}
      onRetry={() => void state.tasksQuery.refetch()}
      testId="tasks-error-state"
      title={state.t("tasks.loadFailedTitle")}
    />
  );
}

function resolveTasksEmptyStateSignals(state: TasksWorkspaceState): {
  readonly hasFilters: boolean;
  readonly hasQuery: boolean;
} {
  const hasNonSpaceRule = state.embeddedInSpaceHub
    ? state.filterRules.some((r) => r.dimensionId !== TASK_RULE_SPACE)
    : state.filterRules.length > 0;
  const hasScalarFilter =
    state.statusIdFilter !== null ||
    state.priorityFilter !== null ||
    state.projectFilter !== null ||
    state.tagFilter.length > 0 ||
    (!state.embeddedInSpaceHub && state.spaceFilter !== null);
  return {
    hasFilters:
      state.groupFilter !== TASKS_GROUP_FILTERS.byKey.All ||
      state.statusFilter !== SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Open ||
      hasNonSpaceRule ||
      hasScalarFilter,
    hasQuery: state.searchQuery.trim().length > 0,
  };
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
  schedulePendingTaskId,
  boardTrackRef,
}: {
  readonly state: TasksWorkspaceState;
  readonly schedulePendingTaskId: TaskId | null | undefined;
  readonly boardTrackRef: React.RefObject<HTMLDivElement | null>;
}): React.ReactElement {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <TasksBoardView
        activeTagFilter={state.tagFilter || undefined}
        bindingsByTaskId={state.bindingsByTaskId}
        groupBy={state.boardGroupBy}
        memberById={state.memberById}
        trackRef={boardTrackRef}
        onClickTag={(tag) => state.setTagFilter((prev) => (prev === tag ? "" : tag))}
        onConvertToDoc={state.handleConvertTaskToDoc}
        onDeleteTask={state.handleDeleteTask}
        onDispatchAde={(task) =>
          state.setDispatchTarget({
            target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: task.id },
            spaceId: task.spaceId,
            title: task.title,
            excerpt: task.descriptionText || task.descriptionMarkdown || task.title,
          })
        }
        onGroupByChange={state.setBoardGroupBy}
        onSwitchToList={() => state.setViewMode("list")}
        onJumpToContext={state.handleJumpToContext}
        onMarkBindingRead={(b) => state.markBindingReadMutation.mutate(b.id)}
        onOpenBinding={(b) => openBindingInHostOrTab(b)}
        onOpenDetail={(task) => state.setDetailTaskId(task.id)}
        onPriorityPickerOpenChange={(taskId, open) => {
          if (open) {
            state.setSelectedTaskId(taskId);
            state.setPriorityPickerTaskId(taskId);
          } else if (state.priorityPickerTaskId === taskId) {
            state.setPriorityPickerTaskId(null);
          }
        }}
        onQuickAddToColumn={
          state.isReadOnly
            ? undefined
            : (contextDefaults) => {
                const resolvedProjectId =
                  contextDefaults.projectId !== undefined
                    ? contextDefaults.projectId
                    : state.projectFilter;
                const resolvedProject = resolvedProjectId
                  ? state.projectById.get(resolvedProjectId)
                  : undefined;
                const prefillSpaceId =
                  contextDefaults.spaceId ?? resolvedProject?.spaceId ?? state.spaceFilter;
                useWorkspaceShellStore.getState().openQuickCapture({
                  intent: QUICK_CAPTURE_INTENTS.byKey.Task,
                  destination: QUICK_CAPTURE_DESTINATIONS.byKey.Space,
                  ...(prefillSpaceId ? { spaceId: prefillSpaceId } : {}),
                  ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
                  ...(contextDefaults.scheduledDate ? { scheduledDate: contextDefaults.scheduledDate } : {}),
                  ...(contextDefaults.priority ? { priority: contextDefaults.priority } : {}),
                  ...(contextDefaults.workflowStateId ? { statusId: contextDefaults.workflowStateId } : {}),
                });
              }
        }
        onSchedulePopoverOpenChange={(taskId, open) => {
          if (open) {
            state.setSelectedTaskId(taskId);
            state.setWhenOpenTaskId(taskId);
          } else if (state.whenOpenTaskId === taskId) {
            state.setWhenOpenTaskId(null);
          }
        }}
        onSelectTask={(taskId) => state.setSelectedTaskId(taskId)}
        onToggleComplete={(task, nextCompleted) =>
          state.toggleTodoMutation.mutate({ task, nextCompleted })
        }
        onToggleSubtask={(subtaskId, nextCompleted) => {
          const sub = state.allTasks.find((t) => t.id === subtaskId);
          if (sub) state.toggleTodoMutation.mutate({ task: sub, nextCompleted });
        }}
        onUpdateSchedule={(task, patch) =>
          state.updateScheduleMutation.mutateAsync({ task, patch })
        }
        priorityPickerTaskId={state.priorityPickerTaskId}
        projectById={state.projectById}
        projects={state.projects}
        readonly={state.isReadOnly}
        rowRefs={state.rowRefs}
        schedulePendingTaskId={schedulePendingTaskId}
        schedulePopoverTaskId={state.whenOpenTaskId}
        selectedTaskId={state.selectedTaskId}
        spacesById={state.spaceById}
        subtasksByTaskId={state.subtasksByTaskId}
        taskSyncIssues={state.taskSyncIssues}
        tasks={state.filteredTasks}
        todayDate={state.todayStr}
        workflowStateById={state.workflowStateById}
        workflowStates={state.workflowStates}
      />
      <TasksPaginationFooter className="shrink-0 py-2" state={state} />
    </div>
  );
}

function TasksPartialScanState({ state }: { readonly state: TasksWorkspaceState }): React.ReactElement {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-6">
      <Empty className="py-12" surface="dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CheckSquareIcon />
          </EmptyMedia>
          <EmptyTitle>{state.t("tasks.partialScanTitle")}</EmptyTitle>
          <EmptyDescription>{state.t("tasks.partialScanDesc")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
      <TasksPaginationFooter className="mt-3 pt-3" state={state} />
    </div>
  );
}

export function TasksWorkspaceContent({
  state,
  scrollToTaskIdRef,
  listScrollRef,
  boardTrackRef,
}: {
  readonly state: TasksWorkspaceState;
  readonly scrollToTaskIdRef: React.MutableRefObject<((taskId: TaskId) => void) | null>;
  readonly listScrollRef: React.RefObject<HTMLDivElement | null>;
  readonly boardTrackRef: React.RefObject<HTMLDivElement | null>;
}): React.ReactElement {
  const agendaDuplicate = useAgendaTaskDuplicate();
  if (state.isTasksPending) return <TasksLoadingSkeleton viewMode={state.viewMode} />;
  if (state.tasksQuery.isError && state.allTasksCount === 0) return <TasksErrorState state={state} />;

  const schedulePendingTaskId = state.updateScheduleMutation.isPending
    ? state.updateScheduleMutation.variables?.taskId
    : null;

  if (state.viewMode === TASKS_VIEW_MODES.byKey.Board) {
    return (
      <TasksBoardContentSection
        boardTrackRef={boardTrackRef}
        schedulePendingTaskId={schedulePendingTaskId}
        state={state}
      />
    );
  }

  if (state.viewMode === TASKS_VIEW_MODES.byKey.Agenda) {
    if (state.agendaFilteredTasks.length === 0 && state.isTasksPartiallyScanned) {
      return <TasksPartialScanState state={state} />;
    }
    const agendaHasUnifiedFilters =
      state.filterRules.length > 0 || state.searchQuery.trim().length > 0;
    const agendaVisibleTaskIds = agendaHasUnifiedFilters
      ? new Set(state.agendaFilteredTasks.map((task) => task.id))
      : undefined;
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-3 lg:overflow-hidden">
        <Suspense fallback={<TasksLoadingSkeleton viewMode={TASKS_VIEW_MODES.byKey.Agenda} />}>
          <HotkeysProvider enabled={!state.isReadOnly} scope="view:agenda">
            <LazyTasksAgendaView
              agendaDate={state.agendaDate}
              onAgendaDateChange={state.setAgendaDate}
              onDuplicateTask={state.isReadOnly ? undefined : agendaDuplicate.duplicateTask}
              onJumpToContext={state.handleJumpToContext}
              onOpenDetail={(task) => state.setDetailTaskId(task.id)}
              onQuickAddToSlot={state.isReadOnly ? undefined : (opts) => state.quickAddMutation.mutate({ ...opts })}
              onSelectTaskId={(taskId) => state.setDetailTaskId(taskId)}
              onToggleComplete={(task, nextCompleted) =>
                state.toggleTodoMutation.mutate({ task, nextCompleted })
              }
              onUpdateSchedule={(task, patch, options) =>
                state.updateScheduleMutation.mutateAsync({
                  task,
                  patch,
                  suppressUndoToast: options?.suppressToast === true,
                })
              }
              onUpdateTask={(task, patch) => state.updateDetailMutation.mutateAsync({ task, patch })}
              readonly={state.isReadOnly}
              schedulePendingTaskId={schedulePendingTaskId}
              // Agenda applies the top-bar unified filters while keeping showCompleted independent
              // whenever no explicit status rule is present.
              showCompletedOverride={resolveAgendaShowCompletedOverride(state.filterRules)}
              statusFilterOverridesCompleted={state.hasStatusRule}
              tasks={state.agendaFilteredTasks}
              todayDate={state.todayStr}
              visibleTaskIds={agendaVisibleTaskIds}
            />
          </HotkeysProvider>
        </Suspense>
      </div>
    );
  }

  if (state.filteredTasks.length === 0 && state.isTasksPartiallyScanned) {
    return <TasksPartialScanState state={state} />;
  }

  if (state.filteredTasks.length === 0) {
    const emptySignals = resolveTasksEmptyStateSignals(state);
    const emptyKind = resolveEmptyKind({
      hasData: false,
      hasFilters: emptySignals.hasFilters,
      hasQuery: emptySignals.hasQuery,
    });
    const isFilterEmpty = canResetEmptyKind(emptyKind);
    let action: React.ReactElement | null = null;
    if (isFilterEmpty) {
      action = (
        <Button
          data-testid="tasks-empty-clear-filters"
          onClick={state.clearAllTaskFilters}
          size="sm"
          type="button"
          variant="outline"
        >
          {state.t("inbox.clearFilter")}
        </Button>
      );
    } else if (!state.isReadOnly) {
      action = (
        <Button
          data-testid="tasks-empty-create-task"
          onClick={() =>
            useWorkspaceShellStore.getState().openQuickCapture({
              intent: QUICK_CAPTURE_INTENTS.byKey.Task,
              destination: state.spaceFilter
                ? QUICK_CAPTURE_DESTINATIONS.byKey.Space
                : QUICK_CAPTURE_DESTINATIONS.byKey.Inbox,
              ...(state.spaceFilter ? { spaceId: state.spaceFilter } : {}),
              ...(state.projectFilter ? { projectId: state.projectFilter } : {}),
            })
          }
          size="sm"
          type="button"
          variant="default"
        >
          <PlusIcon className="size-3.5" />
          <span>{state.t("spaceHub.emptyTasksCta")}</span>
        </Button>
      );
    }
    return (
      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        <Empty className="py-12" data-testid="tasks-empty-state" surface="dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CheckSquareIcon />
            </EmptyMedia>
            <EmptyTitle>
              {isFilterEmpty ? state.t("tasks.emptyTitle") : state.t("tasks.emptyWorkspaceTitle")}
            </EmptyTitle>
            <EmptyDescription>
              {isFilterEmpty
                ? state.t("tasks.filterEmptyDesc")
                : state.t("tasks.emptyDesc", { modKey: detectPlatform() === "mac" ? "⌘" : "Ctrl" })}
            </EmptyDescription>
          </EmptyHeader>
          {action ? <EmptyContent>{action}</EmptyContent> : null}
        </Empty>
      </div>
    );
  }

  return (
    <div
      className={cn("min-h-0 flex-1 overflow-y-auto pb-6", state.selectedBatchIds.size > 0 && "pb-20")}
      ref={listScrollRef}
    >
      <TasksVirtualList scrollToTaskIdRef={scrollToTaskIdRef} state={state} />
      <TasksPaginationFooter className="mt-3 pt-3" state={state} />
    </div>
  );
}
