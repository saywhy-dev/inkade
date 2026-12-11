import type { DocumentRecord, OutlineNode } from "@inkade/core";
import { DocumentFindBar } from "@inkade/editor/core";
import {
  type ProseMirrorOutlineEditorHandle,
  ProseMirrorOutlineEditor,
} from "@inkade/editor/outline";
import { type DailyOutlineResponse, inkadeQueryKeys } from "@inkade/sdk";
import { cn, ScrollArea } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { OutlineKanbanBoard } from "../kanban/OutlineKanbanBoard.tsx";
import { useOutlineEmergencyRecovery } from "../shell/unload-draft-persistence.ts";
import { useOutlineMirrorActions } from "../shell/useOutlineMirrorActions.ts";
import { useScopedFindShortcut } from "../shell/useScopedFindShortcut.ts";
import { TaskSchedulePopover } from "../tasks/TaskSchedulePopover.tsx";
import { DailyAgentAndStreamSection } from "./DailyAgentAndStreamSection.tsx";
import { omitLeadingGhostEmptyRootNodes } from "./daily-outline-helpers.ts";
import { DailyFocusTasksList } from "./DailyFocusTasksList.tsx";
import { DailyNodeContextMenu } from "./DailyNodeContextMenu.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

function DailyKanbanCanvas({
  state,
  dailyDoc,
  findOpen,
  setFindOpen,
  containerRef,
}: {
  readonly state: DailyWorkspaceState;
  readonly dailyDoc: DocumentRecord;
  readonly findOpen: boolean;
  readonly setFindOpen: (open: boolean) => void;
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
}): React.ReactElement {
  return (
    <div
      className={cn(
        "relative flex min-h-0 flex-1 flex-col gap-3 overflow-hidden transition-opacity duration-[var(--duration-quick)]",
        state.dailyQuery.isPlaceholderData && "pointer-events-none opacity-70",
      )}
      ref={containerRef}
    >
      <DocumentFindBar canReplace={false} containerRef={containerRef} onClose={() => setFindOpen(false)} open={findOpen} />
      <OutlineKanbanBoard
        bindings={state.bindingsQuery.data ?? []}
        className="min-h-0 flex-1 pb-3"
        currentDate={state.activeDate}
        documentId={dailyDoc.id}
        groupBy={state.kanbanGroupBy}
        nodes={state.nodes}
        onCreateNode={(input) => state.createNodeMutation.mutate(input)}
        onDispatchToAde={(node) =>
          state.openDispatch({
            documentId: dailyDoc.id,
            documentTitle: dailyDoc.title,
            nodeId: node.id,
            excerpt: node.contentText || node.contentMarkdown,
          })
        }
        onFocusNode={(nodeId) => {
          state.setFocusRootId(nodeId);
          state.setViewMode("outline");
        }}
        onGroupByChange={state.setKanbanGroupBy}
        onMarkBindingRead={(binding) => state.markBindingReadMutation.mutate(binding.id)}
        onMoveNode={(nodeId, move) => state.moveNodeMutation.mutate({ nodeId, move })}
        onOpenBinding={state.openBindingTarget}
        onUnbindBinding={(binding) => state.unbindMutation.mutate(binding.id)}
        onUpdateNode={(nodeId, patch) => state.updateNodeMutation.mutate({ nodeId, patch })}
        renderCardScheduleTrigger={(node) => {
          if (state.isReadOnly || node.checked === true) return null;
          return (
            <TaskSchedulePopover
              compact
              onUpdate={(patch) => state.updateTaskScheduleMutation.mutate({ nodeId: node.id, patch })}
              pending={state.updateTaskScheduleMutation.isPending && state.updateTaskScheduleMutation.variables?.nodeId === node.id}
              todayDate={state.todayStr}
              value={{
                scheduledDate: node.scheduledDate ?? state.activeDate,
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
      {(state.composerOpen || state.currentDocActiveStepBindings.length > 0 || state.currentDocCitationCards.length > 0) && (
        <div className="max-h-[36vh] shrink-0 overflow-y-auto pb-3">
          <DailyAgentAndStreamSection state={state} />
        </div>
      )}
    </div>
  );
}

function DailyOutlineScrollCanvas({
  state,
  dailyDoc,
  findOpen,
  setFindOpen,
  containerRef,
  editorRef,
  mirrorActions,
  displayNodes,
}: {
  readonly state: DailyWorkspaceState;
  readonly dailyDoc: DocumentRecord;
  readonly findOpen: boolean;
  readonly setFindOpen: (open: boolean) => void;
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
  readonly editorRef: React.RefObject<ProseMirrorOutlineEditorHandle | null>;
  readonly mirrorActions: ReturnType<typeof useOutlineMirrorActions>;
  readonly displayNodes: readonly OutlineNode[];
}): React.ReactElement {
  return (
    <ScrollArea className="min-h-0 flex-1" opticalFade>
      <div
        className={cn(
          "relative flex flex-col gap-4 pb-8 transition-opacity duration-[var(--duration-quick)]",
          state.dailyQuery.isPlaceholderData && "pointer-events-none opacity-70",
        )}
        ref={containerRef}
      >
        {state.viewMode === "tasks" ? (
          <>
            <DocumentFindBar canReplace={false} containerRef={containerRef} onClose={() => setFindOpen(false)} open={findOpen} />
            <DailyFocusTasksList state={state} />
          </>
        ) : (
          <ProseMirrorOutlineEditor
            bindings={state.bindingsQuery.data ?? []}
            deferBaseDate={state.activeDate}
            documentId={dailyDoc.id}
            findOpen={findOpen}
            hideRootBreadcrumbTitle={!state.focusRootId}
            highlightedNodeId={state.highlightedNodeId}
            initialFocusRootId={state.focusRootId}
            nodes={displayNodes}
            ref={editorRef}
            onBatchCollapseChange={(collapsed, ids) => void state.handleBatchCollapseChange(collapsed, ids)}
            onBatchMutate={state.handleBatchMutate}
            onClickTag={state.handleClickTag}
            onCopyBlockLink={mirrorActions.handleCopyBlockLink}
            onCreateMirror={mirrorActions.handleCreateOutlineMirror}
            onDeferNode={(node, target) => state.handleDeferNode(dailyDoc.id, state.activeDate, state.nodes, node, target)}
            onDismissRollover={state.dismissRollover}
            onDispatchToAde={(node) =>
              state.openDispatch({
                documentId: dailyDoc.id,
                documentTitle: dailyDoc.title,
                nodeId: node.id,
                excerpt: node.contentText || node.contentMarkdown,
              })
            }
            onFindOpenChange={setFindOpen}
            onFocusRootChange={state.setFocusRootId}
            onMarkBindingRead={(binding) => state.markBindingReadMutation.mutate(binding.id)}
            onOpenBinding={state.openBindingTarget}
            onOpenBlockDeepLink={mirrorActions.handleOpenBlockDeepLink}
            onOpenDate={state.goDate}
            onOpenDocument={state.handleOpenDocument}
            onOpenMirroredSource={(mirrorId) => void mirrorActions.handleOpenMirroredSource(mirrorId)}
            onPromoteToArticle={(rootNode, subtree) =>
              void state.promoteOutlineNode({ documentId: dailyDoc.id, rootNode, subtree })
            }
            onRolloverAll={() => state.rolloverAllMutation.mutate()}
            onRolloverSelected={(ids) => state.rolloverSelectedMutation.mutate(ids)}
            onSearchWorkspaceNodes={mirrorActions.handleSearchWorkspaceNodes}
            onUnbindBinding={(binding) => state.unbindMutation.mutate(binding.id)}
            readOnly={state.isReadOnly || state.dailyQuery.isPlaceholderData}
            rolloverDocDatesById={state.rolloverDocDatesById}
            rolloverTodos={state.rolloverTodos}
            rootTitle={state.activeDate}
            workspaceDocs={state.allDocsQuery.data ?? []}
            workspaceTags={state.workspaceTags}
          />
        )}
        <DailyAgentAndStreamSection state={state} />
      </div>
    </ScrollArea>
  );
}

export function DailyMainCanvas({
  state,
  embedded,
}: {
  readonly state: DailyWorkspaceState;
  readonly embedded: boolean;
}): React.ReactElement | null {
  const { isReadOnly, activeDate, viewMode, dailyQuery, dailyDoc, nodes } = state;
  const [findOpenState, setFindOpenState] = useState<{ readonly forDate: string; readonly open: boolean }>({
    forDate: activeDate,
    open: false,
  });
  const findOpen = findOpenState.forDate === activeDate ? findOpenState.open : false;
  const setFindOpen = (next: boolean) => setFindOpenState({ forDate: activeDate, open: next });
  const dailyFindContainerRef = useRef<HTMLDivElement>(null);
  const outlineEditorRef = useRef<ProseMirrorOutlineEditorHandle>(null);
  const mirrorActions = useOutlineMirrorActions({
    documentId: dailyDoc?.id,
    onHighlightLocalNode: state.setHighlightedNodeId,
  });
  const displayNodes = useMemo(
    () => omitLeadingGhostEmptyRootNodes(nodes, state.bindingsByNode, state.focusRootId),
    [nodes, state.bindingsByNode, state.focusRootId],
  );

  useScopedFindShortcut({
    scope: "primary",
    enabled: !embedded,
    onOpen: () => setFindOpenState({ forDate: activeDate, open: true }),
  });

  const queryClient = useQueryClient();
  const recoverableDate = dailyDoc?.dailyDate ?? activeDate;
  const applyRecoveredDailyNodes = useCallback(
    (nextNodes: readonly OutlineNode[]) => {
      queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(recoverableDate), (prev) =>
        prev ? { ...prev, nodes: nextNodes } : prev,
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
      <DailyNodeContextMenu
        editorRef={outlineEditorRef}
        onCopyBlockLink={mirrorActions.handleCopyBlockLink}
        state={state}
      >
        <DailyKanbanCanvas
          containerRef={dailyFindContainerRef}
          dailyDoc={dailyDoc}
          findOpen={findOpen}
          setFindOpen={setFindOpen}
          state={state}
        />
      </DailyNodeContextMenu>
    );
  }
  return (
    <DailyNodeContextMenu
      editorRef={outlineEditorRef}
      onCopyBlockLink={mirrorActions.handleCopyBlockLink}
      state={state}
    >
      <DailyOutlineScrollCanvas
        containerRef={dailyFindContainerRef}
        dailyDoc={dailyDoc}
        displayNodes={displayNodes}
        editorRef={outlineEditorRef}
        findOpen={findOpen}
        mirrorActions={mirrorActions}
        setFindOpen={setFindOpen}
        state={state}
      />
    </DailyNodeContextMenu>
  );
}
