import type { OutlineNodeId } from "@inkade/core";
import type React from "react";
import { useEffect, useRef } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { dispatchOrOpenThreadDialog, openBindingInHostOrTab } from "../shell/embed-host-bridge.ts";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import { TaskDetailDrawer } from "./TaskDetailDrawer.tsx";
import { TasksBulkActionBar } from "./TasksBulkActionBar.tsx";
import { TasksFilterBar } from "./TasksFilterBar.tsx";
import { TasksHeaderBar } from "./TasksHeaderBar.tsx";
import { TasksQuickAddBar } from "./TasksQuickAddBar.tsx";
import { TasksWorkspaceContent } from "./components/TasksWorkspaceContent.tsx";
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

function TasksViewFilterSection({ state }: { readonly state: TasksWorkspaceState }): React.ReactElement {
  return (
    <TasksFilterBar
      activeFilterCount={state.activeFilterCount}
      activeSavedViewId={state.activeSavedViewId}
      availableTags={state.availableTags}
      createSavedViewPending={state.createTaskSavedViewMutation.isPending}
      filterPopoverOpen={state.filterPopoverOpen}
      groupFilter={state.groupFilter}
      isReadOnly={state.isReadOnly}
      onClearAllFilters={state.clearAllTaskFilters}
      onCreateSavedView={async (name) => {
        await state.createTaskSavedViewMutation.mutateAsync(name);
      }}
      onDeleteSavedView={(id) => state.deleteTaskSavedViewMutation.mutate(id)}
      onFilterPopoverOpenChange={state.setFilterPopoverOpen}
      onGroupFilterChange={state.setGroupFilter}
      onPriorityFilterChange={state.setPriorityFilter}
      onSearchQueryChange={state.setSearchQuery}
      onSelectSavedView={state.applyTaskSavedView}
      onSourceEngineFilterChange={state.setSourceEngineFilter}
      onSpaceFilterChange={state.setSpaceFilter}
      onStatusFilterChange={state.setStatusFilter}
      onTagFilterChange={state.setTagFilter}
      priorityFilter={state.priorityFilter}
      savedViews={state.taskSavedViews}
      searchQuery={state.searchQuery}
      sourceEngineFilter={state.sourceEngineFilter}
      spaceFilter={state.spaceFilter}
      spaces={state.spaces}
      statusFilter={state.statusFilter}
      tagFilter={state.tagFilter}
    />
  );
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

export function TasksView(props: TasksViewProps = {}): React.ReactElement {
  const scrollToNodeIdRef = useRef<((nodeId: OutlineNodeId) => void) | null>(null);
  const quickAddFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const state = useTasksWorkspace({ ...props, scrollToNodeIdRef });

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
      boardGroupBy={state.boardGroupBy}
      canvasWidth={state.canvasWidth}
      groupFilter={state.groupFilter}
      isReadOnly={state.isReadOnly}
      kpiGroups={state.kpiGroups}
      onBoardGroupByChange={state.setBoardGroupBy}
      onCanvasWidthChange={(next) => state.updatePreferences({ layout: { workspaceCanvasWidth: next } })}
      onGroupFilterChange={state.setGroupFilter}
      onShowCardDetailsChange={(next) => state.setShowCardDetails(next)}
      onShowCompletedInAllChange={(next) => state.setShowCompletedInAll(next)}
      onToggleQuickAdd={handleToggleQuickAdd}
      onViewModeChange={state.setViewMode}
      quickAddExpanded={state.quickAddExpanded}
      showCardDetails={state.showCardDetails}
      showCompletedInAll={state.showCompletedInAll}
      viewMode={state.viewMode}
    />
  );

  return (
    <WorkspaceLayout header={header} paneManaged>
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
        <div
          className={`flex min-h-0 w-full flex-1 flex-col gap-2.5 overflow-hidden px-4 pt-3 pb-0 lg:px-6 ${resolveWidthContainerClass(
            state.viewMode === "list"
              ? { kind: "single-column", canvasWidth: state.canvasWidth }
              : { kind: "board-or-agenda" },
          )}`}
          data-testid="tasks-body-container"
        >
          {state.showQuickAddRow && (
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
          )}

          <TasksViewFilterSection state={state} />
          <TasksWorkspaceContent scrollToNodeIdRef={scrollToNodeIdRef} state={state} />

          {!state.isReadOnly && state.selectedBatchIds.size > 0 && (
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
          )}

          <TasksViewOverlays state={state} />
        </div>
      </div>
    </WorkspaceLayout>
  );
}
