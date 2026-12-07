import type { OutlineNode } from "@inkade/core";
import { DocumentFindBar } from "@inkade/editor/core";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { type DailyOutlineResponse, inkadeQueryKeys } from "@inkade/sdk";
import { cn, ScrollArea } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useRef, useState } from "react";
import { useOutlineEmergencyRecovery } from "../shell/unload-draft-persistence.ts";
import { OutlineKanbanBoard } from "../kanban/OutlineKanbanBoard.tsx";
import { useOutlineMirrorActions } from "../shell/useOutlineMirrorActions.ts";
import { useScopedFindShortcut } from "../shell/useScopedFindShortcut.ts";
import { TaskSchedulePopover } from "../tasks/TaskSchedulePopover.tsx";
import { DailyAgentAndStreamSection } from "./DailyAgentAndStreamSection.tsx";
import { DailyFocusTasksList } from "./DailyFocusTasksList.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

export function DailyMainCanvas({
  state,
  embedded,
}: {
  readonly state: DailyWorkspaceState;
  readonly embedded: boolean;
}): React.ReactElement | null {
  const {
    isReadOnly,
    activeDate,
    todayStr,
    viewMode,
    setViewMode,
    kanbanGroupBy,
    setKanbanGroupBy,
    focusRootId,
    setFocusRootId,
    highlightedNodeId,
    setHighlightedNodeId,
    promoteOutlineNode,
    dailyQuery,
    allDocsQuery,
    bindingsQuery,
    dailyDoc,
    nodes,
    workspaceTags,
    rolloverDocDatesById,
    rolloverTodos,
    dismissRollover,
    goDate,
    openDispatch,
    openBindingTarget,
    handleOpenDocument,
    handleClickTag,
    handleBatchCollapseChange,
    handleBatchMutate,
    handleDeferNode,
    createNodeMutation,
    updateNodeMutation,
    moveNodeMutation,
    rolloverAllMutation,
    rolloverSelectedMutation,
    markBindingReadMutation,
    unbindMutation,
    updateTaskScheduleMutation,
  } = state;

  const mirrorActions = useOutlineMirrorActions({
    documentId: dailyDoc?.id,
    onHighlightLocalNode: setHighlightedNodeId,
  });

  const [findOpenState, setFindOpenState] = useState<{
    readonly forDate: string;
    readonly open: boolean;
  }>({ forDate: activeDate, open: false });
  const findOpen = findOpenState.forDate === activeDate ? findOpenState.open : false;
  const setFindOpen = (next: boolean) => setFindOpenState({ forDate: activeDate, open: next });

  const dailyFindContainerRef = useRef<HTMLDivElement>(null);

  useScopedFindShortcut({
    scope: "primary",
    enabled: !embedded,
    onOpen: () => setFindOpenState({ forDate: activeDate, open: true }),
  });

  const queryClient = useQueryClient();
  const recoverableDate = dailyDoc?.dailyDate ?? activeDate;
  const applyRecoveredDailyNodes = useCallback(
    (nextNodes: readonly OutlineNode[]) => {
      queryClient.setQueryData<DailyOutlineResponse>(
        inkadeQueryKeys.dailyOutline(recoverableDate),
        (prev) => (prev ? { ...prev, nodes: nextNodes } : prev),
      );
    },
    [queryClient, recoverableDate],
  );
  const handleDailyRecoverySuccess = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
  }, [queryClient]);
  useOutlineEmergencyRecovery({
    documentId: !isReadOnly ? dailyDoc?.id : undefined,
    loadedNodes: dailyDoc ? nodes : undefined,
    isFetching: dailyQuery.isFetching,
    applyNodesToCache: applyRecoveredDailyNodes,
    onReplaySuccess: handleDailyRecoverySuccess,
  });

  if (!dailyDoc) return null;

  if (viewMode === "kanban") {
    return (
      <div
        className={cn(
          "relative flex min-h-0 flex-1 flex-col gap-3 overflow-hidden transition-opacity duration-[var(--duration-quick)]",
          dailyQuery.isPlaceholderData && "pointer-events-none opacity-70",
        )}
        ref={dailyFindContainerRef}
      >
        <DocumentFindBar
          canReplace={false}
          containerRef={dailyFindContainerRef}
          onClose={() => setFindOpen(false)}
          open={findOpen}
        />
        <OutlineKanbanBoard
          bindings={bindingsQuery.data ?? []}
          className="min-h-0 flex-1 pb-3"
          currentDate={activeDate}
          documentId={dailyDoc.id}
          groupBy={kanbanGroupBy}
          nodes={nodes}
          onCreateNode={(input) => createNodeMutation.mutate(input)}
          onDispatchToAde={(node) =>
            openDispatch({
              documentId: dailyDoc.id,
              documentTitle: dailyDoc.title,
              nodeId: node.id,
              excerpt: node.contentText || node.contentMarkdown,
            })
          }
          onFocusNode={(nodeId) => {
            setFocusRootId(nodeId);
            setViewMode("outline");
          }}
          onGroupByChange={setKanbanGroupBy}
          onMarkBindingRead={(binding) => markBindingReadMutation.mutate(binding.id)}
          onMoveNode={(nodeId, move) => moveNodeMutation.mutate({ nodeId, move })}
          onOpenBinding={openBindingTarget}
          onUnbindBinding={(binding) => unbindMutation.mutate(binding.id)}
          onUpdateNode={(nodeId, patch) => updateNodeMutation.mutate({ nodeId, patch })}
          renderCardScheduleTrigger={(node) => {
            if (isReadOnly || node.checked === true) return null;
            return (
              <TaskSchedulePopover
                compact
                onUpdate={(patch) =>
                  updateTaskScheduleMutation.mutate({
                    nodeId: node.id,
                    patch,
                  })
                }
                pending={
                  updateTaskScheduleMutation.isPending &&
                  updateTaskScheduleMutation.variables?.nodeId === node.id
                }
                todayDate={todayStr}
                value={{
                  scheduledDate: node.scheduledDate ?? activeDate,
                  scheduledSlot: node.scheduledSlot ?? null,
                  durationMin: node.durationMin ?? null,
                  priority: node.priority ?? null,
                  recurrenceRule: node.recurrenceRule ?? null,
                  dueDate: node.dueDate ?? null,
                }}
              />
            );
          }}
        />
        {(state.composerOpen ||
          state.currentDocActiveStepBindings.length > 0 ||
          state.currentDocCitationCards.length > 0) && (
          <div className="max-h-[36vh] shrink-0 overflow-y-auto pb-3">
            <DailyAgentAndStreamSection state={state} />
          </div>
        )}
      </div>
    );
  }

  return (
    <ScrollArea className="min-h-0 flex-1" opticalFade>
      <div
        className={cn(
          "relative flex flex-col gap-4 pb-8 transition-opacity duration-[var(--duration-quick)]",
          dailyQuery.isPlaceholderData && "pointer-events-none opacity-70",
        )}
        ref={dailyFindContainerRef}
      >
        {viewMode === "tasks" ? (
          <>
            <DocumentFindBar
              canReplace={false}
              containerRef={dailyFindContainerRef}
              onClose={() => setFindOpen(false)}
              open={findOpen}
            />
            <DailyFocusTasksList state={state} />
          </>
        ) : (
          <ProseMirrorOutlineEditor
            bindings={bindingsQuery.data ?? []}
            deferBaseDate={activeDate}
            documentId={dailyDoc.id}
            findOpen={findOpen}
            hideRootBreadcrumbTitle={!focusRootId}
            highlightedNodeId={highlightedNodeId}
            initialFocusRootId={focusRootId}
            nodes={nodes}
            onBatchCollapseChange={(collapsed, ids) =>
              void handleBatchCollapseChange(collapsed, ids)
            }
            onBatchMutate={handleBatchMutate}
            onClickTag={handleClickTag}
            onCopyBlockLink={mirrorActions.handleCopyBlockLink}
            onCreateMirror={mirrorActions.handleCreateOutlineMirror}
            onDeferNode={(node, target) =>
              handleDeferNode(dailyDoc.id, activeDate, nodes, node, target)
            }
            onDismissRollover={dismissRollover}
            onDispatchToAde={(node) =>
              openDispatch({
                documentId: dailyDoc.id,
                documentTitle: dailyDoc.title,
                nodeId: node.id,
                excerpt: node.contentText || node.contentMarkdown,
              })
            }
            onFindOpenChange={setFindOpen}
            onFocusRootChange={setFocusRootId}
            onMarkBindingRead={(binding) => markBindingReadMutation.mutate(binding.id)}
            onOpenBinding={openBindingTarget}
            onOpenBlockDeepLink={mirrorActions.handleOpenBlockDeepLink}
            onOpenDate={goDate}
            onOpenDocument={handleOpenDocument}
            onOpenMirroredSource={(mirrorId) =>
              void mirrorActions.handleOpenMirroredSource(mirrorId)
            }
            onPromoteToArticle={(rootNode, subtree) =>
              void promoteOutlineNode({
                documentId: dailyDoc.id,
                rootNode,
                subtree,
              })
            }
            onRolloverAll={() => rolloverAllMutation.mutate()}
            onRolloverSelected={(ids) => rolloverSelectedMutation.mutate(ids)}
            onSearchWorkspaceNodes={mirrorActions.handleSearchWorkspaceNodes}
            onUnbindBinding={(binding) => unbindMutation.mutate(binding.id)}
            readOnly={isReadOnly || dailyQuery.isPlaceholderData}
            rolloverDocDatesById={rolloverDocDatesById}
            rolloverTodos={rolloverTodos}
            rootTitle={activeDate}
            workspaceDocs={allDocsQuery.data ?? []}
            workspaceTags={workspaceTags}
          />
        )}
        <DailyAgentAndStreamSection state={state} />
      </div>
    </ScrollArea>
  );
}
