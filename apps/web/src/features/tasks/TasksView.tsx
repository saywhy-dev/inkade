import type { TaskId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { SpaceIcon } from "@inkade/ui";
import { CheckCircleIcon, FlagIcon, FolderKanbanIcon, HashtagIcon, LayersIcon, PulseIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { getWorkflowStateCategoryStyle } from "../shared/task-presenters.ts";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { openBindingInHostOrTab } from "../shell/embed-host-bridge.ts";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
  UnifiedFilterChipsBar,
  UnifiedFilterTrigger,
} from "../shell/UnifiedFilterBuilder.tsx";
import { TaskDetailDrawer } from "./TaskDetailDrawer.tsx";
import { TasksBulkActionBar } from "./TasksBulkActionBar.tsx";
import { TasksHeaderBar } from "./TasksHeaderBar.tsx";
import { TasksQuickAddBar } from "./TasksQuickAddBar.tsx";
import { TasksSaveViewDialog } from "./components/TasksSaveViewDialog.tsx";
import { TasksWorkspaceContent } from "./components/TasksWorkspaceContent.tsx";
import {
  computeTaskFilterOptionCounts,
  TASK_PRIORITY_NONE_VALUE,
  TASK_RULE_PRIORITY,
  TASK_RULE_PROJECT,
  TASK_RULE_SPACE,
  TASK_RULE_STATUS,
  TASK_RULE_TAG,
  TASK_RULE_WORKFLOW_STATE,
} from "./tasks-filter-rules.ts";
import type {
  TaskGroupFilter,
  TasksViewProps,
  TasksViewUrlState,
  TasksWorkspaceMode,
} from "./types.ts";
import { useTasksWorkspace, type TasksWorkspaceState } from "./useTasksWorkspace.ts";

export type {
  TaskGroupFilter,
  TasksViewProps,
  TasksViewUrlState,
  TasksWorkspaceMode,
};

function useTasksUnifiedFilterModel(state: TasksWorkspaceState): {
  readonly dimensions: readonly FilterDimensionDefinition[];
  readonly rules: readonly ActiveFilterRule[];
  readonly onChangeRules: (next: readonly ActiveFilterRule[]) => void;
} {
  const { t } = useInkadeTranslation();
  const optionCounts = useMemo(
    () => computeTaskFilterOptionCounts(state.topLevelTasks),
    [state.topLevelTasks],
  );

  const dimensions = useMemo<readonly FilterDimensionDefinition[]>(
    () => [
      {
        id: TASK_RULE_STATUS,
        label: t("tasks.dimensionStatus"),
        icon: <CheckCircleIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: [
          { value: "open", label: t("tasks.statusOpen"), count: optionCounts.status.open },
          {
            value: "completed",
            label: t("tasks.statusCompleted"),
            count: optionCounts.status.completed,
          },
          { value: "all", label: t("tasks.statusAll"), count: optionCounts.status.all },
        ],
      },
      {
        id: TASK_RULE_WORKFLOW_STATE,
        label: t("tasks.dimensionWorkflowState"),
        icon: <PulseIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: state.workflowStates.map((wf) => ({
          value: wf.id,
          label: wf.name,
          count: optionCounts.statusId[wf.id] ?? 0,
          icon: <span className={`size-2 rounded-full ${getWorkflowStateCategoryStyle(wf.category).dotClass}`} />,
        })),
      },
      {
        id: TASK_RULE_PRIORITY,
        label: t("common.contextPriority"),
        icon: <FlagIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: [
          { value: "p1", label: t("tasks.priorityP1"), count: optionCounts.priority.p1 },
          { value: "p2", label: t("tasks.priorityP2"), count: optionCounts.priority.p2 },
          { value: "p3", label: t("tasks.priorityP3"), count: optionCounts.priority.p3 },
          { value: "p4", label: t("tasks.priorityP4"), count: optionCounts.priority.p4 },
          {
            value: TASK_PRIORITY_NONE_VALUE,
            label: t("tasks.priorityNone"),
            count: optionCounts.priority.none,
          },
        ],
      },
      {
        id: TASK_RULE_PROJECT,
        label: t("tasks.dimensionProject"),
        icon: <FolderKanbanIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: state.projects
          .filter((p) => p.archivedAt === null)
          .map((p) => ({
            value: p.id,
            label: `${p.keyPrefix} · ${p.name}`,
            count: optionCounts.project[p.id] ?? 0,
          })),
      },
      {
        id: TASK_RULE_SPACE,
        label: t("library.dimensionSpace"),
        icon: <LayersIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: state.spaces
          .filter((space) => space.archivedAt === null)
          .map((space) => ({
            value: space.id,
            label: space.name,
            count: optionCounts.space[space.id] ?? 0,
            icon: <SpaceIcon color={space.color} icon={space.icon} size="xs" />,
          })),
      },
      {
        id: TASK_RULE_TAG,
        label: t("common.contextTags"),
        icon: <HashtagIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: state.availableTags.map(([tag, count]) => ({
          value: tag,
          label: `#${tag}`,
          count,
        })),
      },
    ],
    [optionCounts, state.availableTags, state.projects, state.spaces, state.workflowStates, t],
  );

  return {
    dimensions,
    rules: state.filterRules,
    onChangeRules: state.setFilterRules,
  };
}

function TasksViewOverlays({ state }: { readonly state: TasksWorkspaceState }): React.ReactElement {
  const { detailTask, isReadOnly, navigation, spaceById, spaces, todayStr, workspaceDocs } = state;
  return (
    <>
      <DispatchAdeDialog onClose={() => state.setDispatchTarget(null)} target={state.dispatchTarget} />
      <TaskDetailDrawer
        bindings={detailTask ? (state.bindingsByTaskId.get(detailTask.id) ?? []) : []}
        convertingNoteToDoc={state.convertNoteToDocMutation.isPending}
        deleting={state.deleteTaskMutation.isPending}
        members={state.members}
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
        open={detailTask !== null}
        pending={state.updateDetailMutation.isPending}
        project={detailTask?.projectId ? state.projectById.get(detailTask.projectId) : undefined}
        projects={state.projects}
        readonly={isReadOnly}
        space={detailTask ? spaceById.get(detailTask.spaceId) : undefined}
        spaces={spaces}
        subtasks={detailTask ? (state.subtasksByTaskId.get(detailTask.id) ?? []) : []}
        task={detailTask}
        todayDate={todayStr}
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
}: {
  readonly state: TasksWorkspaceState;
  readonly scrollToTaskIdRef: React.MutableRefObject<((taskId: TaskId) => void) | null>;
}): React.ReactElement {
  return (
    <div
      className={`flex min-h-0 w-full flex-1 flex-col gap-2.5 overflow-hidden px-4 pt-3 pb-0 lg:px-6 ${resolveWidthContainerClass(
        state.viewMode === "list"
          ? { kind: "single-column", canvasWidth: state.canvasWidth }
          : { kind: "board-or-agenda" },
      )}`}
      data-testid="tasks-body-container"
    >
      {state.showQuickAddRow ? (
        <div className="shrink-0">
          <TasksQuickAddBar
            form={state.quickAddForm}
            hasQuickTokens={state.hasQuickTokens}
            inputRef={state.quickAddInputRef}
            isPending={state.quickAddMutation.isPending}
            noteDraft={state.quickAddNote}
            noteExpanded={state.quickAddNoteExpanded}
            onNoteDraftChange={state.setQuickAddNote}
            onPresetChange={state.setQuickAddPreset}
            onSelectProjectId={state.setQuickAddProjectId}
            onSelectSpaceId={state.setQuickAddSpaceId}
            onSelectStatusId={state.setQuickAddStatusId}
            onSubmit={(e) => void state.handleQuickAddSubmit(e)}
            onToggleNoteExpanded={() => state.setQuickAddNoteExpanded((prev) => !prev)}
            parsedQuickSyntax={state.parsedQuickSyntax}
            projects={state.projects}
            quickAddPreset={state.quickAddPreset}
            selectedProjectId={state.quickAddProjectId ?? state.projectFilter}
            selectedSpaceId={state.quickAddSpaceId ?? state.spaceFilter}
            selectedStatusId={state.quickAddStatusId ?? state.statusIdFilter}
            spaces={state.spaces}
            watchedText={state.watchedQuickAddText}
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

export function TasksView(props: TasksViewProps = {}): React.ReactElement {
  const scrollToTaskIdRef = useRef<((taskId: TaskId) => void) | null>(null);
  const quickAddFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const state = useTasksWorkspace({ ...props, scrollToTaskIdRef });
  const filterModel = useTasksUnifiedFilterModel(state);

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
      onDeleteSavedView={(viewId) => state.deleteTaskSavedViewMutation.mutate(viewId)}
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
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
        <UnifiedFilterChipsBar
          dimensions={filterModel.dimensions}
          onChangeRules={filterModel.onChangeRules}
          onClearAll={state.clearAllTaskFilters}
          onSaveView={state.isReadOnly ? undefined : () => setSaveViewOpen(true)}
          rules={filterModel.rules}
          saveViewPending={state.createTaskSavedViewMutation.isPending}
          testId="tasks-active-filter-chips"
        />
        <TasksViewMainBody scrollToTaskIdRef={scrollToTaskIdRef} state={state} />
        <TasksSaveViewDialog
          onOpenChange={setSaveViewOpen}
          onSave={(name) => {
            state.createTaskSavedViewMutation.mutate(name, {
              onSuccess: () => setSaveViewOpen(false),
            });
          }}
          open={saveViewOpen}
          pending={state.createTaskSavedViewMutation.isPending}
        />
      </div>
    </WorkspaceLayout>
  );
}
