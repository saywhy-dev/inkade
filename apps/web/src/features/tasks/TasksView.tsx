import { TASKS_VIEW_MODES, type TaskId, CORE_ENTITY_TYPES } from "@inkade/core";
import { ConfirmActionDialog } from "@inkade/ui";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { SavedViewCreateDialog } from "../../components/SavedViewCreateDialog.tsx";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { openBindingInHostOrTab } from "../shell/embed-host-bridge.ts";
import { resolveWidthContainerClass, type WidthScope } from "../shell/geometry.ts";
import {
  buildCurrentRouteRestoreKey,
  useRegisterRouteSnapshotCapturer,
  useWorkspaceListReturnRestore,
} from "../shell/useWorkspaceListReturnRestore.ts";
import {
  UnifiedFilterChipsBar,
  UnifiedFilterTrigger,
} from "../shell/UnifiedFilterBuilder.tsx";
import { TaskDetailDrawer } from "./TaskDetailDrawer.tsx";
import { TasksBulkActionBar } from "./TasksBulkActionBar.tsx";
import { TasksHeaderBar } from "./TasksHeaderBar.tsx";
import { TasksWorkspaceContent } from "./components/TasksWorkspaceContent.tsx";
import type {
  TaskGroupFilter,
  TasksViewProps,
  TasksViewUrlState,
  TasksWorkspaceMode,
} from "./types.ts";
import { useTasksUnifiedFilterModel } from "./hooks/useTasksUnifiedFilterModel.tsx";
import { TASK_RULE_PROJECT, TASK_RULE_SPACE } from "./tasks-filter-rules.ts";
import { useTaskFocusRequest } from "./useTaskReminderPoller.ts";
import { useTasksWorkspace, type TasksWorkspaceState } from "./useTasksWorkspace.ts";

export type {
  TaskGroupFilter,
  TasksViewProps,
  TasksViewUrlState,
  TasksWorkspaceMode,
};


function TasksViewOverlays({ state }: { readonly state: TasksWorkspaceState }): React.ReactElement {
  const { detailTask, isReadOnly, navigation, spaceById, spaces, todayStr, workspaceDocs } = state;
  return (
    <>
      <ConfirmActionDialog
        confirmLabel={state.t("tasks.deleteTaskConfirm")}
        description={state.t("tasks.deleteTaskConfirmDesc")}
        destructive
        onConfirm={() => {
          const task = state.pendingDeleteTask;
          if (!task || state.deleteTaskMutation.isPending) return;
          void state.deleteTaskMutation
            .mutateAsync(task)
            .then(() => state.clearPendingDeleteTask())
            .catch(() => undefined);
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !state.deleteTaskMutation.isPending) state.clearPendingDeleteTask();
        }}
        open={state.pendingDeleteTask !== null}
        pending={state.deleteTaskMutation.isPending}
        testId="tasks-delete-confirm"
        title={state.t("tasks.deleteTask")}
      />
      <DispatchAdeDialog onClose={() => state.setDispatchTarget(null)} target={state.dispatchTarget} />
      <TaskDetailDrawer
        bindings={detailTask ? (state.bindingsByTaskId.get(detailTask.id) ?? []) : []}
        convertingNoteToDoc={state.convertNoteToDocMutation.isPending}
        deleting={state.deleteTaskMutation.isPending}
        finalFocus={() => state.viewMode === TASKS_VIEW_MODES.byKey.Agenda}
        focusedCommentId={state.focusedCommentId}
        loading={state.detailTaskLoading}
        members={state.members}
        membersLoaded={state.membersLoaded}
        onBackToSource={state.handleCloseDetailAndReturn}
        onConvertNoteToDoc={async (task, noteMarkdown) => {
          const res = await state.convertNoteToDocMutation.mutateAsync({ task, noteMarkdown });
          return res.nextNote;
        }}
        onDelete={async (task) => {
          await state.deleteTaskMutation.mutateAsync(task);
        }}
        onDispatchAde={(task) =>
          state.setDispatchTarget({
            target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: task.id },
            spaceId: task.spaceId,
            title: task.title,
            excerpt: task.descriptionText || task.descriptionMarkdown || task.title,
          })
        }
        onJumpToContext={state.handleJumpToContext}
        onOpenBinding={(b) => openBindingInHostOrTab(b)}
        onOpenChange={(open) => {
          if (!open) state.setDetailTaskId(null);
        }}
        onOpenDocument={(docId) => navigation.openSidePeek(docId)}
        onSave={async (task, patch) => {
          await state.updateDetailMutation.mutateAsync({ task, patch });
        }}
        onSelectParentTask={(parentId) => state.setDetailTaskId(parentId)}
        onSelectSubtask={(sub) => state.setDetailTaskId(sub.id)}
        onToggleComplete={(task, nextCompleted) =>
          state.toggleTodoMutation.mutate({ task, nextCompleted })
        }
        open={state.detailTaskId !== null}
        parentTask={
          detailTask?.parentTaskId
            ? state.allTasks.find((item) => item.id === detailTask.parentTaskId)
            : undefined
        }
        pending={state.updateDetailMutation.isPending}
        project={detailTask?.projectId ? state.projectById.get(detailTask.projectId) : undefined}
        projects={state.projects}
        readonly={isReadOnly}
        space={detailTask ? spaceById.get(detailTask.spaceId) : undefined}
        spaces={spaces}
        subtasks={detailTask ? (state.subtasksByTaskId.get(detailTask.id) ?? []) : []}
        task={detailTask}
        todayDate={todayStr}
        unavailable={state.detailTaskUnavailable}
        workflowState={detailTask ? state.workflowStateById.get(detailTask.statusId) : undefined}
        workflowStates={state.workflowStates}
        workspaceDocs={workspaceDocs}
      />
    </>
  );
}

function TasksViewMainBody({
  state,
  scrollToTaskIdRef,
  listScrollRef,
  boardTrackRef,
  widthScope,
}: {
  readonly state: TasksWorkspaceState;
  readonly scrollToTaskIdRef: React.MutableRefObject<((taskId: TaskId) => void) | null>;
  readonly listScrollRef: React.RefObject<HTMLDivElement | null>;
  readonly boardTrackRef: React.RefObject<HTMLDivElement | null>;
  readonly widthScope?: WidthScope | undefined;
}): React.ReactElement {
  const resolvedScope: WidthScope = widthScope ??
    (state.viewMode === TASKS_VIEW_MODES.byKey.List
      ? { kind: "single-column", canvasWidth: state.canvasWidth }
      : { kind: "board-or-agenda" });
  return (
    <div
      className={`flex min-h-0 w-full flex-1 flex-col overflow-hidden pb-0 ${state.viewMode === TASKS_VIEW_MODES.byKey.Agenda ? "gap-0 px-0 pt-0" : "gap-2.5 px-4 pt-3 lg:px-6"} ${resolveWidthContainerClass(resolvedScope)}`}
      data-testid="tasks-body-container"
    >
      <TasksWorkspaceContent
        boardTrackRef={boardTrackRef}
        listScrollRef={listScrollRef}
        scrollToTaskIdRef={scrollToTaskIdRef}
        state={state}
      />

      {!state.isReadOnly && state.selectedBatchIds.size > 0 ? (
        <TasksBulkActionBar
          isPending={state.batchUpdateMutation.isPending}
          onBatchUpdate={(input) => state.batchUpdateMutation.mutate(input)}
          onClearSelection={state.clearBatchSelection}
          onKeepVisibleOnly={(visibleIds) => state.setSelectedBatchIds(new Set(visibleIds))}
          onSelectAllVisible={() =>
            state.setSelectedBatchIds(new Set(state.visibleOrderedTasks.map((item) => item.id)))
          }
          projects={state.projects}
          selectedAllCompleted={state.selectedAllCompleted}
          selectedCount={state.selectedBatchIds.size}
          selectedIds={state.selectedIdsArray}
          todayStr={state.todayStr}
          visibleOrderedTasks={state.visibleOrderedTasks}
          workflowStates={state.workflowStates}
        />
      ) : null}

      <TasksViewOverlays state={state} />
    </div>
  );
}

interface TasksViewModel {
  readonly state: TasksWorkspaceState;
  readonly filterModel: ReturnType<typeof useTasksUnifiedFilterModel>;
  readonly scrollToTaskIdRef: React.MutableRefObject<((taskId: TaskId) => void) | null>;
  readonly listScrollRef: React.RefObject<HTMLDivElement | null>;
  readonly boardTrackRef: React.RefObject<HTMLDivElement | null>;
  readonly saveViewOpen: boolean;
  readonly setSaveViewOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

function useTasksViewModel(props: TasksViewProps): TasksViewModel {
  const scrollToTaskIdRef = useRef<((taskId: TaskId) => void) | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const boardTrackRef = useRef<HTMLDivElement | null>(null);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const state = useTasksWorkspace({ ...props, scrollToTaskIdRef });
  const filterModel = useTasksUnifiedFilterModel(state);
  useTaskFocusRequest(state.setDetailTaskId);

  const restoreKey = state.embeddedInSpaceHub ? "" : buildCurrentRouteRestoreKey();
  useRegisterRouteSnapshotCapturer(restoreKey, () => {
    if (state.viewMode === TASKS_VIEW_MODES.byKey.List) {
      return {
        kind: "list",
        scrollTop: listScrollRef.current?.scrollTop ?? 0,
        anchorId: state.selectedTaskId,
      };
    }
    if (state.viewMode === TASKS_VIEW_MODES.byKey.Board) {
      return {
        kind: "list",
        scrollTop: boardTrackRef.current?.scrollTop ?? 0,
        scrollLeft: boardTrackRef.current?.scrollLeft ?? 0,
        anchorId: state.selectedTaskId,
      };
    }
    return null;
  });
  useWorkspaceListReturnRestore({
    restoreKey,
    isReady:
      !state.isTasksPending &&
      (state.viewMode === TASKS_VIEW_MODES.byKey.Board || (state.viewMode === TASKS_VIEW_MODES.byKey.List && state.filteredTasks.length > 0)),
    getScrollContainer: () =>
      state.viewMode === TASKS_VIEW_MODES.byKey.Board ? boardTrackRef.current : listScrollRef.current,
    getItemElement: (id) => state.rowRefs.current.get(id as TaskId) ?? null,
    onScrollToItem: (id) => scrollToTaskIdRef.current?.(id as TaskId),
  });

  const { clearBatchSelection, viewMode } = state;
  const prevViewModeRef = useRef(viewMode);
  useEffect(() => {
    const prev = prevViewModeRef.current;
    prevViewModeRef.current = viewMode;
    if (prev === TASKS_VIEW_MODES.byKey.List && viewMode !== TASKS_VIEW_MODES.byKey.List) {
      clearBatchSelection();
    }
  }, [clearBatchSelection, viewMode]);

  return {
    state,
    filterModel,
    scrollToTaskIdRef,
    listScrollRef,
    boardTrackRef,
    saveViewOpen,
    setSaveViewOpen,
  };
}

function TasksWorkspaceBody({
  model,
  widthScope,
}: {
  readonly model: TasksViewModel;
  readonly widthScope?: WidthScope | undefined;
}): React.ReactElement {
  const { state, filterModel, saveViewOpen, scrollToTaskIdRef, listScrollRef, boardTrackRef, setSaveViewOpen } = model;
  const { t } = state;
  const lockedDimensionIds: string[] = [];
  if (state.lockedProjectId) lockedDimensionIds.push(TASK_RULE_PROJECT);
  if (state.lockedSpaceId) lockedDimensionIds.push(TASK_RULE_SPACE);
  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <UnifiedFilterChipsBar
        dimensions={filterModel.dimensions}
        lockedDimensionIds={lockedDimensionIds.length > 0 ? lockedDimensionIds : undefined}
        onChangeRules={filterModel.onChangeRules}
        onClearAll={state.clearAllTaskFilters}
        onSaveView={state.isReadOnly || state.embedded ? undefined : () => setSaveViewOpen(true)}
        rules={filterModel.rules}
        saveViewPending={state.createTaskSavedViewMutation.isPending}
        testId="tasks-active-filter-chips"
      />
      <TasksViewMainBody
        boardTrackRef={boardTrackRef}
        listScrollRef={listScrollRef}
        scrollToTaskIdRef={scrollToTaskIdRef}
        state={state}
        widthScope={widthScope}
      />
      <SavedViewCreateDialog
        description={t("tasks.savedViewNameDesc")}
        namePlaceholder={t("tasks.savedViewNamePlaceholder")}
        onOpenChange={setSaveViewOpen}
        onSubmitName={(name) => {
          state.createTaskSavedViewMutation.mutate(name, {
            onSuccess: () => setSaveViewOpen(false),
          });
        }}
        open={saveViewOpen}
        pendingOverride={state.createTaskSavedViewMutation.isPending}
        title={t("common.filterSaveAsView")}
      />
    </div>
  );
}

/**
 * Headless Tasks workspace for embedding (Project campaign home, future panes).
 * It deliberately owns no WorkspaceLayout, never writes global Tasks view preferences,
 * and honors hard-locked project/space filters plus an explicit WidthScope.
 */
function TasksViewBodyInner(
  props: TasksViewProps & { readonly widthScope?: WidthScope | undefined } = {},
): React.ReactElement {
  const { widthScope, ...workspaceProps } = props;
  const model = useTasksViewModel({ ...workspaceProps, embedded: true });
  return <TasksWorkspaceBody model={model} widthScope={widthScope} />;
}

export function TasksViewBody(
  props: TasksViewProps & { readonly widthScope?: WidthScope | undefined } = {},
): React.ReactElement {
  return (
    <HotkeysProvider scope="view:tasks">
      <TasksViewBodyInner {...props} />
    </HotkeysProvider>
  );
}

function TasksViewInner(props: TasksViewProps = {}): React.ReactElement {
  const model = useTasksViewModel(props);
  const { filterModel, setSaveViewOpen, state } = model;
  const header = (
    <TasksHeaderBar
      activeSavedViewId={state.activeSavedViewId}
      boardGroupBy={state.boardGroupBy}
      canvasWidth={state.canvasWidth}
      embeddedInSpaceHub={state.embeddedInSpaceHub}
      isSavedViewDirty={state.isSavedViewDirty}
      savedViewUpdatePending={state.updateTaskSavedViewMutation.isPending}
      filterSlot={
        <UnifiedFilterTrigger
          align="end"
          compact
          dimensions={filterModel.dimensions}
          onChangeRules={filterModel.onChangeRules}
          onOpenChange={state.setFilterPopoverOpen}
          open={state.filterPopoverOpen}
          rules={filterModel.rules}
          size="sm"
          testId="tasks-filter-trigger"
        />
      }
      groupFilter={state.groupFilter}
      isReadOnly={state.isReadOnly}
      kpiGroups={state.kpiGroups}
      onApplySavedView={(view) => state.applyTaskSavedView(view)}
      onResetSavedView={(view) => state.applyTaskSavedView(view)}
      onUpdateSavedView={(view) => state.updateTaskSavedViewMutation.mutateAsync(view)}
      onBoardGroupByChange={state.setBoardGroupBy}
      onCanvasWidthChange={(next) => state.updatePreferences({ layout: { workspaceCanvasWidth: next } })}
      onCreateSavedView={() => setSaveViewOpen(true)}
      onDeleteSavedView={(viewId) => state.deleteTaskSavedViewMutation.mutateAsync(viewId)}
      onGroupFilterChange={state.setGroupFilter}
      onShowCardDetailsChange={(next) => state.setShowCardDetails(next)}
      onShowCompletedInAllChange={(next) => state.setShowCompletedInAll(next)}
      onOpenQuickAdd={state.openQuickAdd}
      onViewModeChange={(next) => {
        if (state.viewMode === TASKS_VIEW_MODES.byKey.List && next !== TASKS_VIEW_MODES.byKey.List && state.selectedBatchIds.size > 0) {
          state.clearBatchSelection();
        }
        state.setViewMode(next);
      }}
      savedViewDeletePending={state.deleteTaskSavedViewMutation.isPending}
      showCardDetails={state.showCardDetails}
      showCompletedInAll={state.showCompletedInAll}
      taskSavedViews={state.taskSavedViews}
      viewMode={state.viewMode}
    />
  );

  return (
    <WorkspaceLayout header={header} paneManaged>
      <TasksWorkspaceBody model={model} />
    </WorkspaceLayout>
  );
}

export function TasksView(props: TasksViewProps = {}): React.ReactElement {
  return (
    <HotkeysProvider scope="view:tasks">
      <TasksViewInner {...props} />
    </HotkeysProvider>
  );
}
