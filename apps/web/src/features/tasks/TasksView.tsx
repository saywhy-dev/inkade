import type { OutlineNodeId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { SpaceIcon } from "@inkade/ui";
import { CheckCircleIcon, FlagIcon, FolderKanbanIcon, HashtagIcon, LayersIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { dispatchOrOpenThreadDialog, openBindingInHostOrTab } from "../shell/embed-host-bridge.ts";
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
  TASK_ENGINE_MARKDOWN_VALUE,
  TASK_ENGINE_OUTLINE_VALUE,
  TASK_PRIORITY_NONE_VALUE,
  TASK_RULE_ENGINE,
  TASK_RULE_PRIORITY,
  TASK_RULE_SPACE,
  TASK_RULE_TAG,
  TASK_RULE_STATUS,
} from "./tasks-filter-rules.ts";
import type {
  TaskGroupFilter,
  TaskSourceEngineFilter,
  TasksViewProps,
  TasksViewUrlState,
  TasksWorkspaceMode,
} from "./types.ts";
import { useTasksWorkspace, type TasksWorkspaceState } from "./useTasksWorkspace.ts";

export type {
  TaskGroupFilter,
  TaskSourceEngineFilter,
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
    () => computeTaskFilterOptionCounts(state.allTasks),
    [state.allTasks],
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
            count: optionCounts.priority[TASK_PRIORITY_NONE_VALUE],
          },
        ],
      },
      {
        id: TASK_RULE_SPACE,
        label: t("library.dimensionSpace"),
        icon: <FolderKanbanIcon className="size-3.5" />,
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
      {
        id: TASK_RULE_ENGINE,
        label: t("tasks.dimensionSource"),
        icon: <LayersIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: [
          {
            value: TASK_ENGINE_OUTLINE_VALUE,
            label: t("tasks.sourceOutline"),
            count: optionCounts.engine.outline,
          },
          {
            value: TASK_ENGINE_MARKDOWN_VALUE,
            label: t("tasks.sourceMarkdown"),
            count: optionCounts.engine.markdown,
          },
        ],
      },
    ],
    [optionCounts, state.availableTags, state.spaces, t],
  );

  return {
    dimensions,
    rules: state.filterRules,
    onChangeRules: state.setFilterRules,
  };
}

function TasksViewOverlays({ state }: { readonly state: TasksWorkspaceState }): React.ReactElement {
  const { detailItem, isReadOnly, navigation, spaceById, spaces, todayStr, workspaceDocs } = state;
  return (
    <>
      <DispatchAdeDialog onClose={() => state.setDispatchTarget(null)} target={state.dispatchTarget} />
      <TaskDetailDrawer
        convertingNoteToDoc={state.convertNoteToDocMutation.isPending}
        deleting={state.deleteTaskMutation.isPending}
        item={detailItem}
        onConvertNoteToDoc={async (item, noteMarkdown) => {
          const res = await state.convertNoteToDocMutation.mutateAsync({ item, noteMarkdown });
          return res.nextNote;
        }}
        onDelete={async (item) => {
          await state.deleteTaskMutation.mutateAsync(item);
        }}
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
        onJumpToContext={state.handleJumpToContext}
        onOpenBinding={(b) => openBindingInHostOrTab(b)}
        onOpenChange={(open) => {
          if (!open) state.setDetailNodeId(null);
        }}
        onOpenDocument={(docId) => navigation.openDocument(docId)}
        onSave={async (item, patch) => {
          await state.updateDetailMutation.mutateAsync({ item, patch });
        }}
        onToggleComplete={(item, nextChecked) =>
          state.toggleTodoMutation.mutate({ node: item.node, item, nextChecked })
        }
        open={detailItem !== null}
        pending={state.updateDetailMutation.isPending}
        readonly={isReadOnly}
        space={detailItem ? spaceById.get(detailItem.document.spaceId) : undefined}
        spaces={spaces}
        todayDate={todayStr}
        workspaceDocs={workspaceDocs}
      />
    </>
  );
}

function TasksViewMainBody({
  state,
  scrollToNodeIdRef,
}: {
  readonly state: TasksWorkspaceState;
  readonly scrollToNodeIdRef: React.MutableRefObject<((nodeId: OutlineNodeId) => void) | null>;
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
            onSelectLinkDoc={state.setQuickAddLinkDoc}
            onSubmit={(e) => void state.handleQuickAddSubmit(e)}
            onToggleNoteExpanded={() => state.setQuickAddNoteExpanded((prev) => !prev)}
            parsedQuickSyntax={state.parsedQuickSyntax}
            quickAddPreset={state.quickAddPreset}
            selectedLinkDoc={state.quickAddLinkDoc}
            watchedText={state.watchedQuickAddText}
            workspaceDocs={state.workspaceDocs}
          />
        </div>
      ) : null}

      <TasksWorkspaceContent scrollToNodeIdRef={scrollToNodeIdRef} state={state} />

      {!state.isReadOnly && state.selectedBatchIds.size > 0 ? (
        <TasksBulkActionBar
          isPending={state.batchUpdateMutation.isPending}
          onBatchUpdate={(input) => state.batchUpdateMutation.mutate(input)}
          onClearSelection={state.clearBatchSelection}
          onSelectAllVisible={() =>
            state.setSelectedBatchIds(new Set(state.visibleOrderedTasks.map((item) => item.node.id)))
          }
          selectedAllCompleted={state.selectedAllCompleted}
          selectedCount={state.selectedBatchIds.size}
          selectedIds={state.selectedIdsArray}
          todayStr={state.todayStr}
          visibleOrderedTasks={state.visibleOrderedTasks}
        />
      ) : null}

      <TasksViewOverlays state={state} />
    </div>
  );
}

export function TasksView(props: TasksViewProps = {}): React.ReactElement {
  const scrollToNodeIdRef = useRef<((nodeId: OutlineNodeId) => void) | null>(null);
  const quickAddFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const state = useTasksWorkspace({ ...props, scrollToNodeIdRef });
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
        <TasksViewMainBody scrollToNodeIdRef={scrollToNodeIdRef} state={state} />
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
