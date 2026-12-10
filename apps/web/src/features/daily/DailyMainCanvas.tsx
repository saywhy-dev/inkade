import type { DocumentRecord, OutlineNode, OutlineNodeId } from "@inkade/core";
import { DocumentFindBar } from "@inkade/editor/core";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { useInkadeTranslation } from "@inkade/i18n";
import { type DailyOutlineResponse, inkadeQueryKeys } from "@inkade/sdk";
import {
  cn,
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubPopup,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  Kbd,
  ScrollArea,
} from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useRef, useState } from "react";
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import { buildTaskContextMenuEntries } from "../shell/EntityContextMenus.tsx";
import type { EntityContextMenuEntry } from "../shell/EntityContextMenu.tsx";
import { OutlineKanbanBoard } from "../kanban/OutlineKanbanBoard.tsx";
import { useOutlineEmergencyRecovery } from "../shell/unload-draft-persistence.ts";
import { useOutlineMirrorActions } from "../shell/useOutlineMirrorActions.ts";
import { useScopedFindShortcut } from "../shell/useScopedFindShortcut.ts";
import { TaskSchedulePopover } from "../tasks/TaskSchedulePopover.tsx";
import { DailyAgentAndStreamSection } from "./DailyAgentAndStreamSection.tsx";
import { DailyFocusTasksList } from "./DailyFocusTasksList.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

function renderDailyMenuEntries(entries: readonly EntityContextMenuEntry[]): React.ReactNode {
  return entries.map((entry) => {
    if (entry.kind === "separator") return <ContextMenuSeparator key={entry.id} />;
    if (entry.kind === "sub") {
      if (entry.items.length === 0) return null;
      return (
        <ContextMenuSub key={entry.id}>
          <ContextMenuSubTrigger {...(entry.disabled ? { disabled: true } : {})}>
            {entry.icon}
            <span>{entry.label}</span>
          </ContextMenuSubTrigger>
          <ContextMenuSubPopup>{renderDailyMenuEntries(entry.items)}</ContextMenuSubPopup>
        </ContextMenuSub>
      );
    }
    return (
      <ContextMenuItem
        {...(entry.disabled ? { disabled: true } : {})}
        className={entry.variant === "destructive" ? "text-destructive-text focus:text-destructive-text" : undefined}
        key={entry.id}
        onClick={entry.onSelect}
      >
        {entry.icon}
        <span className="flex-1 truncate">{entry.label}</span>
        {entry.shortcut ? (
          <ContextMenuShortcut>
            <Kbd>{entry.shortcut}</Kbd>
          </ContextMenuShortcut>
        ) : null}
      </ContextMenuItem>
    );
  });
}

/**
 * Right-click bridge for Daily canvases. Outline rows carry `data-node-id`, so any card or bullet
 * under the pointer resolves to a node and reuses the shared task context menu instead of a
 * Daily-specific action list.
 */
function DailyNodeContextMenu({
  state,
  children,
}: {
  readonly state: DailyWorkspaceState;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [nodeId, setNodeId] = useState<OutlineNodeId | null>(null);
  const node = nodeId ? (state.nodes.find((entry) => entry.id === nodeId) ?? null) : null;

  const entries = node
    ? buildTaskContextMenuEntries(
        {
          completed: node.checked === true,
          isReadOnly: state.isReadOnly,
          onToggleComplete: () =>
            state.updateNodeMutation.mutate({ nodeId: node.id, patch: { checked: node.checked !== true } }),
          onOpenDetails: () => {
            state.setFocusRootId(node.id);
            state.setViewMode("outline");
          },
          onSchedulePreset: (preset) => {
            if (preset === "anytime") {
              state.updateTaskScheduleMutation.mutate({
                nodeId: node.id,
                patch: { scheduledDate: null, scheduledSlot: null },
              });
              return;
            }
            const targetDate =
              preset === "tomorrow"
                ? computeDeferTargetDate(state.activeDate, "tomorrow")
                : state.activeDate;
            state.updateTaskScheduleMutation.mutate({
              nodeId: node.id,
              patch: {
                scheduledDate: targetDate,
                ...(preset === "tonight" ? { scheduledSlot: "evening" } : {}),
              },
            });
          },
          onSetPriority: (priority) =>
            state.updateTaskScheduleMutation.mutate({ nodeId: node.id, patch: { priority } }),
          onDispatchAde: () =>
            state.openDispatch({
              documentId: state.dailyDoc?.id ?? node.documentId,
              documentTitle: state.dailyDoc?.title ?? state.activeDate,
              nodeId: node.id,
              excerpt: node.contentText || node.contentMarkdown,
            }),
          onDelete: () => state.deleteNodeMutation.mutate(node.id),
        },
        t,
      )
    : [];

  return (
    <div
      className="contents"
      onContextMenuCapture={(event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const row = target.closest("[data-node-id]");
        const resolved =
          row?.getAttribute("data-node-id") ?? state.focusRootId ?? null;
        setNodeId(resolved ? (resolved as OutlineNodeId) : null);
      }}
    >
      <ContextMenu
        onOpenChange={(next) => {
          if (!next) setNodeId(null);
        }}
        open={node !== null}
      >
        <ContextMenuTrigger className="contents">{children}</ContextMenuTrigger>
        <ContextMenuPopup className="min-w-52">{renderDailyMenuEntries(entries)}</ContextMenuPopup>
      </ContextMenu>
    </div>
  );
}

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
}: {
  readonly state: DailyWorkspaceState;
  readonly dailyDoc: DocumentRecord;
  readonly findOpen: boolean;
  readonly setFindOpen: (open: boolean) => void;
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
}): React.ReactElement {
  const mirrorActions = useOutlineMirrorActions({
    documentId: dailyDoc.id,
    onHighlightLocalNode: state.setHighlightedNodeId,
  });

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
            nodes={state.nodes}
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
      <DailyNodeContextMenu state={state}>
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
    <DailyNodeContextMenu state={state}>
      <DailyOutlineScrollCanvas
        containerRef={dailyFindContainerRef}
        dailyDoc={dailyDoc}
        findOpen={findOpen}
        setFindOpen={setFindOpen}
        state={state}
      />
    </DailyNodeContextMenu>
  );
}
