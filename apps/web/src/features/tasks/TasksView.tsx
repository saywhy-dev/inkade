import type { TaskId } from "@inkade/core";
import { ConfirmActionDialog } from "@inkade/ui";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { SavedViewCreateDialog } from "../../components/SavedViewCreateDialog.tsx";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { openBindingInHostOrTab } from "../shell/embed-host-bridge.ts";
import { resolveWidthContainerClass, type WidthScope } from "../shell/geometry.ts";
import {
  UnifiedFilterChipsBar,
  UnifiedFilterTrigger,
} from "../shell/UnifiedFilterBuilder.tsx";
import { TaskDetailDrawer } from "./TaskDetailDrawer.tsx";
import { TasksBulkActionBar } from "./TasksBulkActionBar.tsx";
import { TasksHeaderBar } from "./TasksHeaderBar.tsx";
import { TasksQuickAddBar } from "./TasksQuickAddBar.tsx";
import { TasksWorkspaceContent } from "./components/TasksWorkspaceContent.tsx";
import type {
  TaskGroupFilter,
  TasksViewProps,
  TasksViewUrlState,
  TasksWorkspaceMode,
} from "./types.ts";
import { useTasksUnifiedFilterModel } from "./hooks/useTasksUnifiedFilterModel.tsx";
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
        finalFocus={() => state.viewMode === "agenda"}
        focusedCommentId={state.focusedCommentId}
        loading={state.detailTaskLoading}
        members={state.members}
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
            target: { entityType: "task", entityId: task.id },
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
        onOpenDocument={(docId) => navigation.openDocument(docId)}
        onSave={async (task, patch) => {
          await state.updateDetailMutation.mutateAsync({ task, patch });
        }}
        onSelectSubtask={(sub) => state.setDetailTaskId(sub.id)}
        onToggleComplete={(task, nextCompleted) =>
          state.toggleTodoMutation.mutate({ task, nextCompleted })
        }
        open={state.detailTaskId !== null}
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
  widthScope,
}: {
  readonly state: TasksWorkspaceState;
  readonly scrollToTaskIdRef: React.MutableRefObject<((taskId: TaskId) => void) | null>;
  readonly widthScope?: WidthScope | undefined;
}): React.ReactElement {
  const resolvedScope: WidthScope = widthScope ??
    (state.viewMode === "list"
      ? { kind: "single-column", canvasWidth: state.canvasWidth }
      : { kind: "board-or-agenda" });
  return (
    <div
      className={`flex min-h-0 w-full flex-1 flex-col overflow-hidden pb-0 ${state.viewMode === "agenda" ? "gap-0 px-0 pt-0" : "gap-2.5 px-4 pt-3 lg:px-6"} ${resolveWidthContainerClass(resolvedScope)}`}
      data-testid="tasks-body-container"
    >
      {state.showQuickAddRow ? (
        <div className="shrink-0">
          <TasksQuickAddBar
            inputRef={state.quickAddInputRef}
            isPending={state.quickAddMutation.isPending}
            onPresetChange={state.setQuickAddPreset}
            onSelectProjectId={state.setQuickAddProjectId}
            onSelectSpaceId={state.setQuickAddSpaceId}
            onSelectStatusId={state.setQuickAddStatusId}
            onSubmit={(payload) =>
              state.quickAddMutation
                .mutateAsync({
                  rawText: payload.rawText,
                  dismissedTokenIds: payload.dismissedTokenIds,
                  descriptionMarkdown: payload.descriptionMarkdown,
                  spaceId: state.quickAddSpaceId ?? state.spaceFilter ?? undefined,
                  projectId: state.quickAddProjectId ?? state.projectFilter ?? undefined,
                  statusId: state.quickAddStatusId ?? undefined,
                })
                .then(() => undefined)
            }
            projects={state.projects}
            quickAddPreset={state.quickAddPreset}
            referenceDate={state.todayStr}
            selectedProjectId={state.quickAddProjectId ?? state.projectFilter}
            selectedSpaceId={state.quickAddSpaceId ?? state.spaceFilter}
            selectedStatusId={state.quickAddStatusId ?? state.statusIdFilter}
            spaces={state.spaces}
            workflowStates={state.workflowStates}
          />
        </div>
      ) : null}

      <TasksWorkspaceContent scrollToTaskIdRef={scrollToTaskIdRef} state={state} />

      {!state.isReadOnly && state.selectedBatchIds.size > 0 ? (
        <TasksBulkActionBar
          isPending={state.batchUpdateMutation.isPending}
          onBatchUpdate={(input) => state.batchUpdateMutation.mutate(input)}
          onClearSelection={state.clearBatchSelection}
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
  readonly saveViewOpen: boolean;
  readonly setSaveViewOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly handleToggleQuickAdd: () => void;
}

function useTasksViewModel(props: TasksViewProps): TasksViewModel {
  const scrollToTaskIdRef = useRef<((taskId: TaskId) => void) | null>(null);
  const quickAddFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const state = useTasksWorkspace({ ...props, scrollToTaskIdRef });
  const filterModel = useTasksUnifiedFilterModel(state);
  useTaskFocusRequest(state.setDetailTaskId);

  useEffect(() => () => {
    if (quickAddFocusTimerRef.current !== null) clearTimeout(quickAddFocusTimerRef.current);
  }, []);

  const handleToggleQuickAdd = (): void => {
    state.setQuickAddExpanded((prev) => {
      const next = !prev;
      if (next) {
        if (quickAddFocusTimerRef.current !== null) clearTimeout(quickAddFocusTimerRef.current);
        quickAddFocusTimerRef.current = setTimeout(() => {
          quickAddFocusTimerRef.current = null;
          state.quickAddInputRef.current?.focus();
        }, 0);
      }
      return next;
    });
  };

  return { state, filterModel, scrollToTaskIdRef, saveViewOpen, setSaveViewOpen, handleToggleQuickAdd };
}

function TasksWorkspaceBody({
  model,
  widthScope,
}: {
  readonly model: TasksViewModel;
  readonly widthScope?: WidthScope | undefined;
}): React.ReactElement {
  const { state, filterModel, saveViewOpen, scrollToTaskIdRef, setSaveViewOpen } = model;
  const { t } = state;
  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <UnifiedFilterChipsBar
        dimensions={filterModel.dimensions}
        onChangeRules={filterModel.onChangeRules}
        onClearAll={state.clearAllTaskFilters}
        onSaveView={state.isReadOnly || state.embedded ? undefined : () => setSaveViewOpen(true)}
        rules={filterModel.rules}
        saveViewPending={state.createTaskSavedViewMutation.isPending}
        testId="tasks-active-filter-chips"
      />
      <TasksViewMainBody scrollToTaskIdRef={scrollToTaskIdRef} state={state} widthScope={widthScope} />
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
export function TasksViewBody(
  props: TasksViewProps & { readonly widthScope?: WidthScope | undefined } = {},
): React.ReactElement {
  const { widthScope, ...workspaceProps } = props;
  const model = useTasksViewModel({ ...workspaceProps, embedded: true });
  return <TasksWorkspaceBody model={model} widthScope={widthScope} />;
}

export function TasksView(props: TasksViewProps = {}): React.ReactElement {
  const model = useTasksViewModel(props);
  const { filterModel, handleToggleQuickAdd, setSaveViewOpen, state } = model;
  const header = (
    <TasksHeaderBar
      activeSavedViewId={state.activeSavedViewId}
      boardGroupBy={state.boardGroupBy}
      canvasWidth={state.canvasWidth}
      embeddedInSpaceHub={state.embeddedInSpaceHub}
      filterSlot={
        <UnifiedFilterTrigger
          compact
          dimensions={filterModel.dimensions}
          onChangeRules={filterModel.onChangeRules}
          onOpenChange={state.setFilterPopoverOpen}
          open={state.filterPopoverOpen}
          rules={filterModel.rules}
          testId="tasks-filter-trigger"
        />
      }
      groupFilter={state.groupFilter}
      isReadOnly={state.isReadOnly}
      kpiGroups={state.kpiGroups}
      onApplySavedView={(view) => state.applyTaskSavedView(view)}
      onBoardGroupByChange={state.setBoardGroupBy}
      onCanvasWidthChange={(next) => state.updatePreferences({ layout: { workspaceCanvasWidth: next } })}
      onCreateSavedView={() => setSaveViewOpen(true)}
      onDeleteSavedView={(viewId) => state.deleteTaskSavedViewMutation.mutateAsync(viewId)}
      onGroupFilterChange={state.setGroupFilter}
      onShowCardDetailsChange={(next) => state.setShowCardDetails(next)}
      onShowCompletedInAllChange={(next) => state.setShowCompletedInAll(next)}
      onToggleQuickAdd={handleToggleQuickAdd}
      onViewModeChange={state.setViewMode}
      quickAddExpanded={state.quickAddExpanded}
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
